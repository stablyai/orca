import { describe, expect, it, vi } from 'vitest'
import { AGENT_TUI_CLEAR_INPUT_MAX } from '#shared/agent-launch/startup/agent-tui-input-clear'
import { threadPromptDigest } from '#shared/notifications/thread-snooze'
import { readTerminalQuestion } from '#shared/terminal/input/terminal-question'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { RpcDispatcher } from '../../dispatcher'
import { CLIENT_WRITE_METHODS } from '../client-writes/client-write-methods'
import { TERMINAL_SEND_METHODS } from './terminal-send-method'
import { TERMINAL_VIEWPORT_METHODS_BEFORE_STREAMS } from './terminal-viewport-methods'

const SECRET_BEARER_TOKEN = 'secret-bearer-token-do-not-leak-0123456789abcdef'

describe('mobile terminal driver identity boundary', () => {
  it('replaces mobile bearer-token client.id with pairedDeviceId before publishing driver state', async () => {
    const runtime = new OrcaRuntimeService()
    runtime.parts.ptyHost.setPtyController({
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => 'bash'
    })
    runtime.parts.registry.registerPty('pty-1', 'wt-1')
    const { records } = runtime.parts
    const handle = records.issuePtyHandle(records.ptysById.get('pty-1')!)
    const dispatcher = new RpcDispatcher({
      runtime,
      methods: [...TERMINAL_SEND_METHODS, ...TERMINAL_VIEWPORT_METHODS_BEFORE_STREAMS]
    })

    const observedDrivers: unknown[] = []
    const unsubscribe = runtime.parts.views.subscribeToDriverChanges('pty-1', (driver) => {
      observedDrivers.push(driver)
    })

    try {
      await runtime.parts.views.handleMobileSubscribe('pty-1', 'dev-mobile-1', {
        cols: 80,
        rows: 24
      })
      const response = await dispatcher.dispatch(
        {
          id: 'req-1',
          authToken: '',
          method: 'terminal.send',
          params: {
            terminal: handle,
            text: 'ls\r',
            client: { id: SECRET_BEARER_TOKEN, type: 'mobile' }
          }
        },
        {
          callerScope: { kind: 'mobile', delegated: false },
          pairedDeviceId: 'dev-mobile-1',
          clientId: SECRET_BEARER_TOKEN,
          clientKind: 'mobile',
          caller: { kind: 'paired-device', deviceId: 'dev-mobile-1' }
        }
      )
      expect(response.ok).toBe(true)
      expect(runtime.parts.views.getDriver('pty-1')).toEqual({
        kind: 'mobile',
        clientId: 'dev-mobile-1'
      })
      expect(JSON.stringify(observedDrivers)).not.toContain(SECRET_BEARER_TOKEN)
      expect(observedDrivers).toContainEqual({ kind: 'mobile', clientId: 'dev-mobile-1' })

      runtime.parts.views.onClientDisconnected('dev-mobile-1')
      expect(runtime.parts.views.getDriver('pty-1')).toEqual({ kind: 'idle' })
    } finally {
      unsubscribe()
      await runtime.parts.exits.onPtyExit('pty-1', 0)
    }
  })

  it('presses Enter for a remembered send whose viewing phone disconnects after the text', async () => {
    const phone = await viewingPhone((data) => data === NOTES)
    try {
      await phone.sendNotes()

      expect(phone.writes).toEqual([NOTES, '\r'])
      expect(await phone.askForAnswer()).toMatchObject({
        ok: true,
        result: { send: { accepted: true } }
      })
      expect(phone.runtime.parts.views.getDriver('pty-1')).toEqual({ kind: 'idle' })
    } finally {
      await phone.runtime.parts.exits.onPtyExit('pty-1', 0)
    }
  })

  it('types and submits a message asked for whole though its phone leaves after the clear', async () => {
    const phone = await viewingPhone((data) => data === AGENT_TUI_CLEAR_INPUT_MAX)
    try {
      await phone.sendNotes({
        client: { id: 'dev-mobile-1', type: 'mobile' },
        clearInput: true,
        precedingWrites: [{ text: 'photo.png', settleMs: 0 }]
      })

      expect(phone.writes).toEqual([AGENT_TUI_CLEAR_INPUT_MAX, 'photo.png', NOTES, '\r'])
      expect(await phone.askForAnswer()).toMatchObject({
        ok: true,
        result: { send: { accepted: true } }
      })
    } finally {
      await phone.runtime.parts.exits.onPtyExit('pty-1', 0)
    }
  })

  it('stops an answer at Escape, so its later keys never reach the prompt', async () => {
    const client = { id: 'dev-mobile-1', type: 'mobile' }
    let phone!: Awaited<ReturnType<typeof viewingPhone>>
    let escaped: Promise<unknown> | undefined
    phone = await viewingPhone((data) => {
      if (data === '1') {
        escaped = phone.sendNotes({ client, text: '\x1b', enter: false, clientWriteId: undefined })
      }
      return false
    })
    try {
      await phone.sendNotes({
        client,
        text: '2',
        enter: false,
        precedingWrites: [{ text: '1', settleMs: 50 }]
      })
      await escaped

      expect(phone.writes).toEqual(['1', '\x1b'])
      expect(await phone.askForAnswer()).toMatchObject({
        ok: true,
        result: { send: { accepted: false } }
      })
    } finally {
      await phone.runtime.parts.exits.onPtyExit('pty-1', 0)
    }
  })

  it('types nothing for a remembered send whose phone disconnects while the launch composer holds it', async () => {
    const phone = await viewingPhone()
    const held = Promise.withResolvers<void>()
    const composerReady = Promise.withResolvers<boolean>()
    phone.runtime.parts.startupPrompts.launchComposerReady = () => {
      held.resolve()
      return composerReady.promise
    }
    try {
      const sent = phone.sendNotes()
      await held.promise
      phone.disconnect()
      composerReady.resolve(true)
      await sent

      expect(phone.writes).toEqual([])
      expect(await phone.askForAnswer()).toMatchObject({
        ok: true,
        result: { send: { accepted: false } }
      })
    } finally {
      await phone.runtime.parts.exits.onPtyExit('pty-1', 0)
    }
  })

  // Allow is a bare "1", and the first command can be answered on the computer while it travels. "y" is a yes
  // in Codex, and a letter of a sentence someone types as the command comes up.
  it('drops a key once its terminal asks what the phone had not shown, but never locks it', async () => {
    const asks = (summary: string) => JSON.stringify({ approval: { tool: 'Bash', summary } })
    let asked = asks('pnpm test')
    let askedAt = 1
    const writes: string[] = []
    const runtime = new OrcaRuntimeService(undefined, undefined, {
      getAgentProviderSessionRowsForPane: (paneKey) => [
        {
          paneKey,
          worktreeId: 'wt-1',
          state: 'waiting',
          prompt: '',
          agentType: 'claude',
          interactivePrompt: asked,
          receivedAt: askedAt,
          stateStartedAt: 1,
          connectionId: null
        }
      ]
    })
    runtime.parts.ptyHost.setPtyController({
      write: (_ptyId, data) => writes.push(data) > 0,
      kill: () => true,
      getForegroundProcess: async () => 'claude'
    })
    runtime.parts.registry.registerPty('pty-1', 'wt-1', null, {
      tabId: 'tab-1',
      leafId: '11111111-1111-4111-8111-111111111111'
    })
    const { records } = runtime.parts
    const terminal = records.issuePtyHandle(records.ptysById.get('pty-1')!)
    const dispatcher = new RpcDispatcher({ runtime, methods: TERMINAL_SEND_METHODS })
    const type = (text: string, meantFor: object) =>
      dispatcher.dispatch({
        id: text,
        authToken: '',
        method: 'terminal.send',
        params: { terminal, text, ...meantFor }
      })
    const allow = (summary: string) => type('1', { requireInteractivePrompt: asks(summary) })
    try {
      expect(await allow('pnpm test')).toMatchObject({ result: { send: { accepted: true } } })
      asked = asks('git branch -D old')
      expect(await allow('pnpm test')).toMatchObject({ result: { send: { accepted: false } } })
      vi.useFakeTimers({ toFake: ['Date'], now: 10_000 })
      askedAt = 10_000
      for (const interactivePromptSeen of [null, threadPromptDigest(asks('pnpm test'))]) {
        expect(await type('y', { interactivePromptSeen })).toMatchObject({
          result: { send: { accepted: false } }
        })
      }
      await type('a', { interactivePromptSeen: threadPromptDigest(asked) })
      // The phone may never hear of it, though the agent keeps reporting it.
      vi.setSystemTime(15_000)
      askedAt = 15_000
      await type('b', { interactivePromptSeen: null })
      expect(writes).toEqual(['1', 'a', 'b'])
    } finally {
      vi.useRealTimers()
      await runtime.parts.exits.onPtyExit('pty-1', 0)
    }
  })

  // Two helpers ask at once: as one is answered the next takes its place, and the hooks name neither in time.
  it('answers only the question the terminal shows, once, and lets a message begun before it go on', async () => {
    const asks = (summary: string) => JSON.stringify({ approval: { tool: 'Bash', summary } })
    const rule = '\u2500'.repeat(40)
    const question = (command: string) => [rule, ` ${command}`, ' Do you want to proceed?']
    const live = (command: string) => [...question(command), ' \u276f 1. Yes', '   2. No']
    const box = ['   1. Yes', '   2. No', rule, '\u276f please', rule]
    const writes: string[] = []
    const runtime = new OrcaRuntimeService()
    runtime.parts.ptyHost.setPtyController({
      write: (_ptyId, data) => writes.push(data) > 0,
      kill: () => true,
      getSize: () => ({ cols: 40, rows: 16 }),
      getForegroundProcess: async () => 'claude'
    })
    const pane = { tabId: 'tab-1', leafId: '11111111-1111-4111-8111-111111111111' }
    runtime.parts.registry.registerPty('pty-1', 'wt-1', null, pane)
    const { records, agents, ingestion } = runtime.parts
    const pty = records.ptysById.get('pty-1')!
    pty.launchAgent = 'claude'
    const terminal = records.issuePtyHandle(pty)
    const dispatcher = new RpcDispatcher({ runtime, methods: TERMINAL_SEND_METHODS })
    const draw = (screen: string[]) =>
      ingestion.onPtyData('pty-1', `\x1b[2J\x1b[H${screen.join('\r\n')}`, Date.now())
    const send = (text: string, meantFor: object) =>
      dispatcher.dispatch({
        id: text,
        authToken: '',
        method: 'terminal.send',
        params: { terminal, text, interactivePromptSeen: null, ...meantFor }
      })
    const sawFirst = {
      screenQuestionSeen: threadPromptDigest(readTerminalQuestion(live('top'))!)
    }
    try {
      for (const command of ['top', 'rm a']) {
        const status = { state: 'waiting' as const, interactivePrompt: asks(command) }
        agents.askedPrompts.follow(`${pane.tabId}:${pane.leafId}`, status, () => {})
      }
      draw(live('top'))
      await send('allow rm', { requireInteractivePrompt: asks('rm a') })
      await send('looks good', { screenQuestionSeen: 'hidden', enter: true })
      // Pressed twice, both keys can arrive before the next one is drawn.
      const [yes, again] = [send('1', sawFirst), send('1', sawFirst)]
      await yes
      draw(live('rm a'))
      await again
      // Its letters stand in "to proceed" too.
      await send('allow top', { requireInteractivePrompt: asks('top') })
      // With a message begun Claude takes no key for an answer.
      draw([...question('rm a'), ...box])
      await send('y', { screenQuestionSeen: null })
      // Words for an answer's own field can arrive together too.
      const field = (words: string) => [...question('rm a'), '   1. Yes', ` \u276f 2. ${words}`]
      const sawSecond = {
        screenQuestionSeen: threadPromptDigest(readTerminalQuestion(live('rm a'))!)
      }
      draw(field('Type something'))
      const [o, k] = [send('o', sawSecond), send('k', sawSecond)]
      await o
      draw(field('o'))
      await k
      expect(writes).toEqual(['1', 'y', 'o', 'k'])
    } finally {
      await runtime.parts.exits.onPtyExit('pty-1', 0)
    }
  })

  it('keeps typing after Backspace, clears stuck answers on failed writes, and submits preview option 1', async () => {
    const rule = '\u2500'.repeat(40)
    const question = (title: string) => [rule, ` ${title}`]
    const field = (words: string) => [
      ...question('Do you want to proceed?'),
      '   1. Yes',
      ` \u276f 2. ${words}`
    ]
    const previewScreen = [
      ...question('Which layout do you prefer?'),
      ' \u276f 1. Compact',
      '   2. Spacious',
      '   Preview: compact'
    ]
    const previewPrompt = JSON.stringify({
      questions: [
        {
          question: 'Which layout do you prefer?',
          options: [
            { label: 'Compact', preview: 'compact' },
            { label: 'Spacious', preview: 'spacious' }
          ]
        }
      ]
    })
    let currentPrompt: string | undefined
    let allowWrite = true
    const writes: string[] = []
    const runtime = new OrcaRuntimeService(undefined, undefined, {
      getAgentProviderSessionRowsForPane: (paneKey) =>
        currentPrompt
          ? [
              {
                paneKey,
                worktreeId: 'wt-1',
                state: 'waiting',
                prompt: '',
                agentType: 'claude',
                toolName: 'AskUserQuestion',
                interactivePrompt: currentPrompt,
                receivedAt: 1,
                stateStartedAt: 1,
                connectionId: null
              }
            ]
          : []
    })
    runtime.parts.ptyHost.setPtyController({
      write: (_ptyId, data) => {
        if (!allowWrite) {
          return false
        }
        writes.push(data)
        return true
      },
      kill: () => true,
      getSize: () => ({ cols: 40, rows: 16 }),
      getForegroundProcess: async () => 'claude'
    })
    const pane = { tabId: 'tab-1', leafId: '22222222-2222-4222-8222-222222222222' }
    runtime.parts.registry.registerPty('pty-2', 'wt-1', null, pane)
    const { records, ingestion } = runtime.parts
    const pty = records.ptysById.get('pty-2')!
    pty.launchAgent = 'claude'
    const terminal = records.issuePtyHandle(pty)
    const dispatcher = new RpcDispatcher({ runtime, methods: TERMINAL_SEND_METHODS })
    const draw = (screen: string[]) =>
      ingestion.onPtyData('pty-2', `\x1b[2J\x1b[H${screen.join('\r\n')}`, Date.now())
    let catchUps = 0
    const origCatchUp = runtime.parts.screens.trustedScreens.catchUp.bind(
      runtime.parts.screens.trustedScreens
    )
    vi.spyOn(runtime.parts.screens.trustedScreens, 'catchUp').mockImplementation(async (ptyId) => {
      catchUps += 1
      return origCatchUp(ptyId)
    })
    const waitUntilHeld = async () => {
      const target = catchUps + 2
      await vi.waitFor(() => expect(catchUps).toBeGreaterThanOrEqual(target))
    }
    const send = (text: string, extra: object = {}) =>
      dispatcher.dispatch({
        id: `${text}-${writes.length}`,
        authToken: '',
        method: 'terminal.send',
        params: { terminal, text, interactivePromptSeen: null, ...extra }
      })
    try {
      // 1a. Backspace after the first key renders reverts the field to its earlier screen.
      draw(field('Type something'))
      const sawField = {
        screenQuestionSeen: threadPromptDigest(readTerminalQuestion(field('Type something'))!)
      }
      expect(await send('x', sawField)).toMatchObject({ result: { send: { accepted: true } } })
      draw(field('x'))
      expect(await send('\x7f', sawField)).toMatchObject({ result: { send: { accepted: true } } })
      draw(field('Type something'))
      expect(await send('y', sawField)).toMatchObject({ result: { send: { accepted: true } } })

      // 1b. Backspace arriving before the typed key renders still unblocks the replacement key.
      draw(field('y'))
      expect(await send('z', sawField)).toMatchObject({ result: { send: { accepted: true } } })
      expect(await send('\x7f', sawField)).toMatchObject({ result: { send: { accepted: true } } })
      expect(await send('w', sawField)).toMatchObject({ result: { send: { accepted: true } } })

      // 2. A write that fails after beforeWrite (throw or refused settlement) must not hold the next press.
      draw(field('yw'))
      allowWrite = false
      await send('!', sawField)
      allowWrite = true
      expect(await send('?', sawField)).toMatchObject({ result: { send: { accepted: true } } })
      draw(field('yw?'))
      expect(await send('!', { ...sawField, requireWriteSettlement: true })).toMatchObject({
        result: { send: { accepted: false } }
      })
      expect(await send('.', sawField)).toMatchObject({ result: { send: { accepted: true } } })

      // 3. Preview option 1 is already focused, so '1' leaves the screen unchanged before Enter,
      //    while a racing second submit still waits for the first Enter and is refused on the next prompt.
      currentPrompt = previewPrompt
      draw(previewScreen)
      const sawPreview = {
        interactivePromptSeen: threadPromptDigest(previewPrompt),
        screenQuestionSeen: 'hidden'
      }
      const firstPreview = send('\r', {
        ...sawPreview,
        enter: false,
        precedingWrites: [{ text: '1', settleMs: 10 }]
      })
      expect(await firstPreview).toMatchObject({ result: { send: { accepted: true } } })
      const nextApproval = JSON.stringify({ approval: { tool: 'Bash', summary: 'rm a' } })
      const racingPreview = send('\r', {
        ...sawPreview,
        enter: false,
        precedingWrites: [{ text: '1', settleMs: 10 }]
      })
      await waitUntilHeld()
      currentPrompt = nextApproval
      draw([...question('rm a\n Do you want to proceed?'), ' \u276f 1. Yes', '   2. No'])
      expect(await racingPreview).toMatchObject({ result: { send: { accepted: false } } })

      // 4. Submit tab of a preview question commits on '1', so a racing '1' still waits and is refused.
      const submitTab = [
        ...question('Review your answers'),
        ' Which layout do you prefer?',
        ' Ready to submit your answers?',
        ' \u276f 1. Submit answers',
        '   2. Cancel'
      ]
      currentPrompt = previewPrompt
      draw(submitTab)
      const sawSubmitTab = {
        screenQuestionSeen: threadPromptDigest(readTerminalQuestion(submitTab)!)
      }
      expect(await send('1', sawSubmitTab)).toMatchObject({ result: { send: { accepted: true } } })
      const submitRace = send('1', sawSubmitTab)
      await waitUntilHeld()
      const approvalTwo = [
        ...question('git status'),
        ' Do you want to proceed?',
        ' \u276f 1. Yes',
        '   2. No'
      ]
      const approvalThree = [
        ...question('rm -rf /'),
        ' Do you want to proceed?',
        ' \u276f 1. Yes',
        '   2. No'
      ]
      currentPrompt = JSON.stringify({ approval: { tool: 'Bash', summary: 'git status' } })
      draw(approvalTwo)
      expect(await submitRace).toMatchObject({ result: { send: { accepted: false } } })

      // 5. Pointer release, Space, or arrow keys between rapid approval taps still hold the second tap.
      const sawTwo = {
        screenQuestionSeen: threadPromptDigest(readTerminalQuestion(approvalTwo)!)
      }
      expect(await send('1', sawTwo)).toMatchObject({ result: { send: { accepted: true } } })
      expect(await send('\x1b[<0;1;1m', sawTwo)).toMatchObject({
        result: { send: { accepted: true } }
      })
      expect(await send(' ', sawTwo)).toMatchObject({ result: { send: { accepted: true } } })
      expect(await send('\x1b[A', sawTwo)).toMatchObject({ result: { send: { accepted: true } } })
      expect(await send('\x1b[D', sawTwo)).toMatchObject({ result: { send: { accepted: true } } })
      const tapTwo = send('1', sawTwo)
      await waitUntilHeld()
      draw(approvalThree)
      expect(await tapTwo).toMatchObject({ result: { send: { accepted: false } } })

      // 6. When chunk 1 already wrote and a later Enter suffix fails, lastAnswered stays intact.
      const approvalFour = [
        ...question('git clean -fd'),
        ' Do you want to proceed?',
        ' \u276f 1. Yes',
        '   2. No'
      ]
      const sawThree = {
        screenQuestionSeen: threadPromptDigest(readTerminalQuestion(approvalThree)!)
      }
      let writeCount = 0
      runtime.parts.ptyHost.setPtyController({
        write: (_ptyId, data) => {
          writeCount += 1
          if (writeCount === 2) {
            return false
          }
          writes.push(data)
          return true
        },
        kill: () => true,
        getSize: () => ({ cols: 40, rows: 16 }),
        getForegroundProcess: async () => 'claude'
      })
      await send('1', { ...sawThree, enter: true })
      const afterPartial = send('1', sawThree)
      await waitUntilHeld()
      draw(approvalFour)
      expect(await afterPartial).toMatchObject({ result: { send: { accepted: false } } })

      expect(writes).toEqual([
        'x',
        '\x7f',
        'y',
        'z',
        '\x7f',
        'w',
        '?',
        '.',
        '1',
        '\r',
        '1',
        '1',
        '\x1b[<0;1;1m',
        ' ',
        '\x1b[A',
        '\x1b[D',
        '1'
      ])
    } finally {
      await runtime.parts.exits.onPtyExit('pty-2', 0)
    }
  })

  it('distinguishes submit-like preview questions from the Claude Submit tab', async () => {
    const rule = '\u2500'.repeat(40)
    const question = (title: string) => [rule, ` ${title}`]
    const previewAsk = (questions: [string, [string, string][]][]) =>
      JSON.stringify({
        questions: questions.map(([text, options]) => ({
          question: text,
          options: options.map(([label, preview]) => ({ label, preview }))
        }))
      })
    const submitLikeOptionMultiPrompt = previewAsk([
      [
        'Which action should the button run?',
        [
          ['Submit answers', 'POST /submit'],
          ['Cancel', 'Discard edits']
        ]
      ],
      [
        'Which fallback action?',
        [
          ['Submit answers', 'POST /fallback'],
          ['Cancel', 'Abort fallback']
        ]
      ]
    ])
    let currentPrompt: string | undefined
    const writes: string[] = []
    const runtime = new OrcaRuntimeService(undefined, undefined, {
      getAgentProviderSessionRowsForPane: (paneKey) =>
        currentPrompt
          ? [
              {
                paneKey,
                worktreeId: 'wt-1',
                state: 'waiting',
                prompt: '',
                agentType: 'claude',
                toolName: 'AskUserQuestion',
                interactivePrompt: currentPrompt,
                receivedAt: 1,
                stateStartedAt: 1,
                connectionId: null
              }
            ]
          : []
    })
    runtime.parts.ptyHost.setPtyController({
      write: (_ptyId, data) => writes.push(data) > 0,
      kill: () => true,
      getSize: () => ({ cols: 40, rows: 16 }),
      getForegroundProcess: async () => 'claude'
    })
    const pane = { tabId: 'tab-1', leafId: '33333333-3333-4333-8333-333333333333' }
    runtime.parts.registry.registerPty('pty-3', 'wt-1', null, pane)
    const { records, ingestion } = runtime.parts
    const pty = records.ptysById.get('pty-3')!
    pty.launchAgent = 'claude'
    const terminal = records.issuePtyHandle(pty)
    const dispatcher = new RpcDispatcher({ runtime, methods: TERMINAL_SEND_METHODS })
    const draw = (screen: string[]) =>
      ingestion.onPtyData('pty-3', `\x1b[2J\x1b[H${screen.join('\r\n')}`, Date.now())
    let catchUps = 0
    const origCatchUp = runtime.parts.screens.trustedScreens.catchUp.bind(
      runtime.parts.screens.trustedScreens
    )
    const catchUpSpy = vi
      .spyOn(runtime.parts.screens.trustedScreens, 'catchUp')
      .mockImplementation(async (ptyId) => {
        catchUps += 1
        return origCatchUp(ptyId)
      })
    const waitUntilHeld = async () => {
      const target = catchUps + 2
      await vi.waitFor(() => expect(catchUps).toBeGreaterThanOrEqual(target))
    }
    const send = (text: string, extra: object = {}) =>
      dispatcher.dispatch({
        id: `${text}-${writes.length}`,
        authToken: '',
        method: 'terminal.send',
        params: { terminal, text, interactivePromptSeen: null, ...extra }
      })
    const assertPreviewPickLands = async (prompt: string, screen: string[]) => {
      currentPrompt = prompt
      draw(screen)
      expect(
        await send('\r', {
          interactivePromptSeen: threadPromptDigest(prompt),
          screenQuestionSeen: 'hidden',
          enter: false,
          precedingWrites: [{ text: '1', settleMs: 10 }]
        })
      ).toMatchObject({ result: { send: { accepted: true } } })
    }
    const assertSubmitTabBlocksRace = async (
      prompt: string,
      screen: string[],
      nextCommand: string
    ) => {
      currentPrompt = prompt
      draw(screen)
      const sawTab = { screenQuestionSeen: threadPromptDigest(readTerminalQuestion(screen)!) }
      expect(await send('1', sawTab)).toMatchObject({ result: { send: { accepted: true } } })
      const race = send('1', sawTab)
      await waitUntilHeld()
      currentPrompt = JSON.stringify({ approval: { tool: 'Bash', summary: nextCommand } })
      draw([...question(nextCommand), ' Do you want to proceed?', ' \u276f 1. Yes', '   2. No'])
      expect(await race).toMatchObject({ result: { send: { accepted: false } } })
    }
    try {
      // 1. Submit-like question text (with an indented numbered description line) still submits option 1.
      await assertPreviewPickLands(
        previewAsk([
          [
            'Ready to submit your answers?',
            [
              ['Compact', 'compact'],
              ['Spacious \u2502 padded', 'spacious']
            ]
          ]
        ]),
        [
          ...question('Ready to submit your answers?'),
          ' \u276f 1. Compact',
          '      2. Details inline',
          '   2. Spacious \u2502 padded',
          '   Preview: compact'
        ]
      )
      // 2. Preview options literally named ["Submit answers", "Cancel"] still submit option 1 on Q1.
      await assertPreviewPickLands(submitLikeOptionMultiPrompt, [
        ...question('Which action should the button run?'),
        ' \u276f 1. Submit answers',
        '   2. Cancel',
        '   Preview: POST /submit'
      ])
      // 3. Wrapped longer labels and side-by-side wrapped/truncated preview options still submit option 1.
      await assertPreviewPickLands(
        previewAsk([
          [
            'Ready to submit your answers?',
            [
              ['Submit answers now', 'POST /submit'],
              ['Cancel and keep', 'Keep draft']
            ]
          ]
        ]),
        [
          ...question('Ready to submit your answers?'),
          ' \u276f 1. Submit answers',
          '      now',
          '   2. Cancel',
          '      and keep',
          '   Preview: POST /submit'
        ]
      )
      await assertPreviewPickLands(
        previewAsk([
          [
            'Which deployment target?',
            [
              ['Deploy to production', 'prod'],
              ['Deploy to preview', 'preview']
            ]
          ]
        ]),
        [
          ...question('Which deployment target?'),
          ' \u276f 1. Deploy to    \u2502 \u250c\u2500\u2500\u2500\u2510',
          '      producti\u2026   \u2502 \u2502ok \u2502',
          '   2. Deploy to pr\u2026 \u2502 \u2514\u2500\u2500\u2500\u2518'
        ]
      )
      // 4. Submit tabs (all-preview multi-question, wrapped 1./2. with footer, truncated prompt + 3rd row) still block races.
      await assertSubmitTabBlocksRace(
        submitLikeOptionMultiPrompt,
        [
          ...question('Review your answers'),
          ' Which action should the button run?',
          '   \u2192 Submit answers',
          ' Which fallback action?',
          '   \u2192 Submit answers',
          ' Ready to submit your answers?',
          ' \u276f 1. Submit answers',
          '      Send all answers to Claude',
          '   2. Cancel'
        ],
        'git status'
      )
      await assertSubmitTabBlocksRace(
        previewAsk([
          [
            'Which action?',
            [
              ['Submit', 'POST /submit'],
              ['Cancel', 'Discard edits']
            ]
          ]
        ]),
        [
          ...question('Review your answers'),
          ' Which action?',
          ' Ready to submit your',
          ' answers?',
          ' \u276f 1. Submit',
          '      answers',
          '   2. Can',
          '      cel',
          '   Enter to select'
        ],
        'rm -rf /'
      )
      await assertSubmitTabBlocksRace(
        submitLikeOptionMultiPrompt,
        [
          ...question('Which action should the button run?'),
          '   \u2192 Submit answers',
          ' Ready to submit your ans\u2026',
          ' \u276f 1. Submit answers',
          '   2. Cancel',
          '   3. Chat about this'
        ],
        'git reset --hard'
      )
      expect(writes).toEqual(['1', '\r', '1', '\r', '1', '\r', '1', '\r', '1', '1', '1'])
    } finally {
      catchUpSpy.mockRestore()
      await runtime.parts.exits.onPtyExit('pty-3', 0)
    }
  })
})

const NOTES = 'note a\nnote b'

/** A phone viewing pty-1 that sends notes it can ask about later; it can drop right after a write. */
async function viewingPhone(disconnectsAfter: (data: string) => boolean = () => false) {
  const runtime = new OrcaRuntimeService()
  const socket = new AbortController()
  const writes: string[] = []
  const disconnect = (): void => {
    socket.abort()
    runtime.parts.views.onClientDisconnected('dev-mobile-1')
  }
  runtime.parts.ptyHost.setPtyController({
    write: (_ptyId, data) => {
      writes.push(data)
      if (disconnectsAfter(data)) {
        disconnect()
      }
      return true
    },
    kill: () => true,
    getForegroundProcess: async () => 'bash'
  })
  runtime.parts.registry.registerPty('pty-1', 'wt-1')
  const { records } = runtime.parts
  const terminal = records.issuePtyHandle(records.ptysById.get('pty-1')!)
  const dispatcher = new RpcDispatcher({
    runtime,
    methods: [...TERMINAL_SEND_METHODS, ...CLIENT_WRITE_METHODS]
  })
  const caller = {
    callerScope: { kind: 'mobile', delegated: false },
    pairedDeviceId: 'dev-mobile-1',
    clientKind: 'mobile',
    caller: { kind: 'paired-device', deviceId: 'dev-mobile-1' }
  } as const
  await runtime.parts.views.handleMobileSubscribe('pty-1', 'dev-mobile-1', { cols: 80, rows: 24 })
  return {
    runtime,
    writes,
    disconnect,
    sendNotes: (extra: object = {}) =>
      dispatcher.dispatch(
        {
          id: 'req-1',
          authToken: '',
          method: 'terminal.send',
          params: { terminal, text: NOTES, enter: true, clientWriteId: 'write-1', ...extra }
        },
        { ...caller, signal: socket.signal }
      ),
    askForAnswer: () =>
      dispatcher.dispatch(
        {
          id: 'req-2',
          authToken: '',
          method: 'clientWrite.answer',
          params: { method: 'terminal.send', clientWriteId: 'write-1' }
        },
        caller
      )
  }
}
