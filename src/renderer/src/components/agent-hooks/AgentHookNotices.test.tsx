// @vitest-environment happy-dom
import { StrictMode } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Toaster } from 'sonner'
import { TooltipProvider } from '@/components/ui/tooltip'
import type {
  AgentHookEdit,
  AgentHookNotice
} from '../../../../shared/agent-hook-listener/configuration/agent-hook-notice'
import type { AgentHookInstallStatus } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { useAppStore } from '@/store'
import { localAgentInventoryContextKey } from '@/runtime/hosts/preflight/local-preflight-context-key'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { AgentHookNotices, editAgentHooks, setAllAgentHooks } from './AgentHookNotices'

const originalApi = window.api

const detect = (agents: AgentHookEdit['agents'], all = true) =>
  useAppStore.setState({
    localDetectedAgentIdsByContext: { [localAgentInventoryContextKey(undefined, all)]: agents }
  })

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  Object.defineProperty(window, 'api', { value: originalApi, configurable: true, writable: true })
})

const broken = (
  agent: 'claude' | 'codex' | 'gemini',
  configPath: string
): AgentHookInstallStatus => ({
  agent,
  state: 'error',
  configPath,
  managedHooksPresent: false,
  detail: 'Could not parse',
  failureKind: 'parse'
})

/** Mounts the notices and returns main's side of them, plus every clipboard write. */
function mount(main: Partial<typeof window.api.settings> = {}) {
  let notify: (notice: AgentHookNotice) => void = () => {}
  const copied: string[] = []
  Object.defineProperty(window, 'api', {
    value: {
      ...originalApi,
      settings: {
        ...originalApi?.settings,
        setAgentHookEnabled: async () => {
          throw new Error('disk I/O error')
        },
        ...main,
        onAgentHookNotice: (callback: typeof notify) => {
          notify = callback
          return () => {}
        }
      },
      ui: { ...originalApi?.ui, writeClipboardText: async (text: string) => copied.push(text) }
    },
    configurable: true,
    writable: true
  })
  render(
    <TooltipProvider>
      <AgentHookNotices />
      <Toaster />
    </TooltipProvider>
  )
  const fail = (
    failed: AgentHookInstallStatus[],
    agents: AgentHookEdit['agents'] = failed.map((status) => status.agent)
  ) =>
    act(async () =>
      notify({
        kind: 'settled',
        agents,
        failed,
        enabled: true,
        origin: 'master'
      })
    )
  return { copied, fail }
}

it('copies every failed agent’s path, and shows a mixed batch as one toast without the syntax line', async () => {
  const { copied, fail } = mount()
  const claude = broken('claude', '/qa/.claude/settings.json')
  await fail([claude, broken('codex', '/qa/.codex/hooks.json')])
  await act(async () =>
    fireEvent.click(await screen.findByRole('button', { name: 'settings files' }))
  )
  expect(copied).toEqual(['/qa/.claude/settings.json\n/qa/.codex/hooks.json'])

  await fail([claude, { ...broken('codex', '/qa/.codex/hooks.json'), failureKind: undefined }])
  const [toast, ...others] = await screen.findAllByRole('alertdialog')
  expect(others).toEqual([])
  expect(toast.textContent).toBe(
    'Couldn’t turn on live status for Claude and CodexShow detailsTry again'
  )
})

it('names two failed agents and counts three', async () => {
  const { fail } = mount()
  const agents = [broken('claude', '/qa/a'), broken('codex', '/qa/b'), broken('gemini', '/qa/c')]
  await fail(agents.slice(0, 2))
  await screen.findByRole('alertdialog', {
    name: 'Couldn’t turn on live status for Claude and Codex'
  })
  await fail(agents)
  await screen.findByRole('alertdialog', { name: 'Couldn’t turn on live status for 3 agents' })
})

const failedWith = (
  agent: 'claude' | 'codex',
  cause: Partial<AgentHookInstallStatus>
): AgentHookInstallStatus => ({
  ...broken(agent, `/qa/${agent}.json`),
  failureKind: undefined,
  ...cause
})

const PERMISSION = 'Orca doesn’t have permission to change the Codex settings file.'
const READ = 'Orca couldn’t read the Codex settings file.'

it.each<[Partial<AgentHookInstallStatus>, string]>([
  [{ failureKind: 'parse' }, 'Fix the syntax error in the Codex settings file, then try again.'],
  [{ failureKind: 'read' }, READ],
  [{ failureKind: 'read', errorCode: 'EACCES' }, READ],
  [{ errorCode: 'EACCES' }, PERMISSION],
  [{ errorCode: 'EPERM' }, PERMISSION],
  [{ errorCode: 'EROFS' }, PERMISSION],
  [{ errorCode: 'ENOSPC', configPath: '' }, 'Your disk is full.'],
  [{ errorCode: 'EDQUOT' }, 'Your disk is full.'],
  [{ skipReason: 'cli_not_found', configPath: '' }, 'Orca couldn’t find Codex on this computer.'],
  [{ failureKind: 'version' }, 'This Codex version doesn’t support live status.'],
  // A cause Orca cannot name, or a file it cannot point at, shows only its details.
  [{}, 'Show details'],
  [{ errorCode: 'EBUSY' }, 'Show details'],
  [{ failureKind: 'race' }, 'Show details'],
  [{ skipReason: 'cli_presence_unknown' }, 'Show details'],
  [{ errorCode: 'EACCES', configPath: '' }, 'Show details'],
  [{ failureKind: 'read', configPath: '' }, 'Show details']
])('explains %j as "%s"', async (cause, sentence) => {
  const { fail } = mount()
  await fail([failedWith('codex', cause)])
  expect((await screen.findByRole('alertdialog')).textContent).toBe(
    `Couldn’t turn on live status for Codex${sentence}Try again`
  )
})

it('copies exactly the shown details of an unnamed error, closed for each new failure and absent when named or blank', async () => {
  const resized: (() => void)[] = []
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resized.push(callback)
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
  )
  const { copied, fail } = mount()
  const long = `EBUSY: resource busy or locked, rename '/qa/${'x'.repeat(600)}'`
  await fail([
    failedWith('claude', { errorCode: 'EIO', detail: 'read failed' }),
    failedWith('codex', { errorCode: 'EBUSY', detail: long })
  ])
  await screen.findByRole('alertdialog', { name: /Claude and Codex/ })
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Show details' })))
  const shown = screen.getByRole('region', { name: 'Details' }).textContent ?? ''
  expect(shown).toMatch(/^Claude\nEIO\nread failed\n\nCodex\nEBUSY: resource busy .*x…$/)
  expect(shown).toHaveLength(500)
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Copy details' })))
  expect(copied).toEqual([shown])

  // The box grew, so the same failure is shown again to be measured.
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(80)
  await act(async () => resized.forEach((callback) => callback()))
  await act(() => new Promise<void>((resolve) => setTimeout(resolve)))
  expect(screen.getByRole('region', { name: 'Details' }).textContent).toBe(shown)

  await fail([failedWith('codex', { errorCode: 'EBUSY', detail: long })])
  await screen.findByRole('alertdialog', { name: 'Couldn’t turn on live status for Codex' })
  expect(screen.getByRole('button', { name: 'Show details' })).toBeTruthy()
  expect(screen.queryByRole('region', { name: 'Details' })).toBeNull()

  await fail([failedWith('claude', { detail: '  ' })])
  await screen.findByRole('alertdialog', { name: 'Couldn’t turn on live status for Claude' })
  expect(screen.queryByRole('button', { name: /details/ })).toBeNull()

  await fail([failedWith('codex', { errorCode: 'EACCES', detail: long })])
  await screen.findByText(/Orca doesn’t have permission/)
  expect(screen.queryByRole('button', { name: /details/ })).toBeNull()
})

it('says when the edit itself was not saved', async () => {
  mount()
  await act(() => editAgentHooks({ agents: ['codex'], enabled: false }))
  const toast = await screen.findByRole('alertdialog', {
    name: 'Couldn’t remove CLI hooks for Codex'
  })
  expect(toast.textContent).toContain('Orca couldn’t save your settings.')
  // The toast this replaced must finish closing before the environment goes away.
  await waitFor(() => expect(screen.getAllByRole('alertdialog')).toHaveLength(1))
})

it.each<[Partial<AgentHookInstallStatus>, Partial<AgentHookInstallStatus>, string]>([
  [
    { errorCode: 'EACCES' },
    { errorCode: 'EROFS' },
    'Orca doesn’t have permission to change their settings files.'
  ],
  [{ failureKind: 'read' }, { failureKind: 'read' }, 'Orca couldn’t read their settings files.'],
  [{ errorCode: 'ENOSPC' }, { errorCode: 'EDQUOT' }, 'Your disk is full.'],
  [{ errorCode: 'EACCES' }, { failureKind: 'read' }, 'Show details'],
  [{ errorCode: 'EACCES' }, {}, 'Show details'],
  [{ errorCode: 'EACCES' }, { errorCode: 'EACCES', configPath: '' }, 'Show details']
])('gives two agents failing with %j and %j "%s"', async (claude, codex, sentence) => {
  const { fail } = mount()
  await fail([failedWith('claude', claude), failedWith('codex', codex)])
  expect((await screen.findByRole('alertdialog')).textContent).toBe(
    `Couldn’t turn on live status for Claude and Codex${sentence}Try again`
  )
})

const TRY_AGAIN = { name: 'Try again' }

it('Try again never turns hooks back on after the user turned them off', async () => {
  const saved = { agentStatusHooksEnabled: true }
  const installs: string[][] = []
  const saves = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
  const mainSave = Promise.withResolvers<void>()
  const answers = saves.map((save) => save.promise)
  const settings = { ...getDefaultSettings('/qa'), agentStatusHooksEnabled: true }
  useAppStore.setState({ settings })
  mount({
    set: async (updates) => {
      await (updates.agentStatusHooksEnabled ? mainSave.promise : undefined)
      return { ...settings, ...Object.assign(saved, updates) }
    },
    // Main saves and installs an edit it is not told to drop; the first two saves fail.
    setAgentHookEnabled: async ({ agents }: AgentHookEdit) => {
      await answers.shift()
      saved.agentStatusHooksEnabled = true
      installs.push(agents)
      return []
    }
  })
  const open = editAgentHooks({ agents: ['codex'], enabled: true })
  saves[0].reject(new Error('disk I/O error'))
  await act(() => open)
  const tryAgain = await screen.findByRole('button', TRY_AGAIN)

  const late = editAgentHooks({ agents: ['claude'], enabled: true })
  await act(() => setAllAgentHooks(false))
  // The open toast is still on screen while it closes.
  await act(async () => fireEvent.click(tryAgain))
  saves[1].reject(new Error('disk I/O error'))
  await act(() => late)
  await waitFor(() => expect(screen.queryAllByRole('alertdialog')).toEqual([]))
  expect(saved.agentStatusHooksEnabled).toBe(false)
  expect(installs).toEqual([])

  // The main switch's own late save, with nothing changing in the store to retire it.
  const lateOn = setAllAgentHooks(true)
  await act(() => setAllAgentHooks(false))
  mainSave.reject(new Error('disk I/O error'))
  await act(() => lateOn)
  // Sonner draws a new toast on the next timer.
  await act(() => new Promise<void>((resolve) => setTimeout(resolve)))
  expect(screen.queryAllByRole('alertdialog')).toEqual([])
})

it('offers a failed save again only until the next saved hook choice, and never clears it for an older success', async () => {
  const settings = { ...getDefaultSettings('/qa'), agentStatusHooksEnabled: false }
  // Off from the command line keeps the switch off but drops the automatic mark.
  const automatic = { version: 3, phase: 'settled', autoOff: true } as const
  const explicit = { version: 3, phase: 'settled' } as const
  const choose = (agentHookAdmission: typeof automatic | typeof explicit): Promise<void> =>
    act(async () => useAppStore.setState({ settings: { ...settings, agentHookAdmission } }))
  const rejects: (() => void)[] = []
  const set = (): Promise<never> =>
    new Promise((_, reject) => rejects.push(() => reject(new Error('disk I/O error'))))
  detect(['claude', 'codex'])
  await choose(automatic)
  const { fail } = mount({ set })
  const clickTryAgain = (): Promise<void> =>
    act(async () => void fireEvent.click(screen.getAllByRole('button', TRY_AGAIN)[0]))
  const failOnSave = async (): Promise<void> => {
    const edit = setAllAgentHooks(true)
    rejects.at(-1)?.()
    await act(() => edit)
    await screen.findByRole('button', TRY_AGAIN)
  }

  await failOnSave()
  await fail([], ['claude', 'codex'])
  await act(async () =>
    useAppStore.setState({
      settings: { ...settings, agentHookAdmission: { ...automatic, phase: 'awaiting_launch' } }
    })
  )
  await clickTryAgain()
  expect(rejects).toHaveLength(2)

  for (const newest of [explicit, { ...explicit }]) {
    await failOnSave()
    const sent = rejects.length
    await choose(newest)
    await clickTryAgain()
    expect(rejects).toHaveLength(sent)
    await waitFor(() => expect(screen.queryAllByRole('alertdialog')).toEqual([]))
  }
})

it('keeps another agent’s late failure but not one a newer edit replaced', async () => {
  const save = Promise.withResolvers<AgentHookInstallStatus[]>()
  const answers = [save.promise, Promise.resolve([])]
  mount({ setAgentHookEnabled: async () => answers.shift() ?? [] })
  const older = editAgentHooks({ agents: ['claude', 'codex'], enabled: true })
  await act(() => editAgentHooks({ agents: ['claude'], enabled: false }))
  save.resolve([broken('claude', '/qa/a'), broken('codex', '/qa/b')])
  await act(() => older)
  await screen.findByRole('alertdialog', { name: 'Couldn’t turn on live status for Codex' })
})

it('sends every failed agent in one retry', async () => {
  const edits: AgentHookEdit[] = []
  const { fail } = mount({
    setAgentHookEnabled: async (edit) => {
      edits.push(edit)
      return []
    }
  })
  await fail([broken('claude', '/qa/a'), broken('codex', '/qa/b')])
  await act(async () => fireEvent.click(await screen.findByRole('button', TRY_AGAIN)))
  expect(edits).toEqual([
    { agents: ['claude', 'codex'], enabled: true, origin: 'master', retry: 'saved' }
  ])
})

it('always says when the main switch was not saved, naming no agent before any is known', async () => {
  const set = async (): Promise<never> => {
    throw new Error('disk I/O error')
  }
  // Agents of a focused WSL project are not this computer's.
  useAppStore.setState({
    settings: getDefaultSettings('/qa'),
    detectedAgentIds: ['claude'],
    localDetectedAgentIdsByContext: {}
  })
  mount({ set })
  await act(() => setAllAgentHooks(true))
  const unnamed = 'Agent settings could not be saved. Try again.'
  await screen.findByRole('alertdialog', { name: unnamed })
  // Known without the list ever being opened.
  detect(['claude', 'codex', 'gemini'], false)
  await act(() => setAllAgentHooks(false))
  await screen.findByRole('alertdialog', { name: 'Couldn’t remove CLI hooks for 3 agents' })
  await waitFor(() => expect(screen.getAllByRole('alertdialog')).toHaveLength(1))
})

it('drops an agent whose hooks another window turned off from an open failure', async () => {
  const choose = (selectedHookIds: ('claude' | 'codex' | 'gemini')[]): Promise<void> =>
    act(async () =>
      useAppStore.setState({
        settings: {
          ...getDefaultSettings('/qa'),
          agentHookAdmission: { version: 3, phase: 'settled', selectedHookIds }
        }
      })
    )
  await choose(['claude', 'codex', 'gemini'])
  const { fail } = mount()
  await fail([broken('claude', '/qa/a'), broken('codex', '/qa/b')])
  await choose(['codex', 'gemini'])
  await screen.findByRole('alertdialog', { name: 'Couldn’t turn on live status for Codex' })
  await choose(['gemini'])
  await waitFor(() => expect(screen.queryAllByRole('alertdialog')).toEqual([]))

  await choose(['claude'])
  await fail([broken('claude', '/qa/a')])
  await screen.findByRole('alertdialog')
  const settings = useAppStore.getState().settings!
  await act(async () =>
    useAppStore.setState({ settings: { ...settings, disabledTuiAgents: ['claude'] } })
  )
  await waitFor(() => expect(screen.queryAllByRole('alertdialog')).toEqual([]))
})

it('counts the on-notice shown once on first visible display, skipping hidden notices dismissed unseen', async () => {
  const originalVisibility = Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState')
  let visibility: DocumentVisibilityState = 'hidden'
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => visibility
  })
  const setVisibility = (next: DocumentVisibilityState) =>
    act(async () => {
      visibility = next
      document.dispatchEvent(new Event('visibilitychange'))
    })

  let notify: (notice: AgentHookNotice) => void = () => {}
  const tracked: { name: string; props: Record<string, unknown> }[] = []
  useAppStore.setState({
    settings: { ...getDefaultSettings('/qa'), agentStatusHooksEnabled: true }
  })
  Object.defineProperty(window, 'api', {
    value: {
      ...originalApi,
      telemetryTrack: async (name: string, props: Record<string, unknown>) => {
        tracked.push({ name, props })
        return true
      },
      settings: {
        ...originalApi?.settings,
        onAgentHookNotice: (callback: typeof notify) => {
          notify = callback
          return () => {}
        }
      }
    },
    configurable: true,
    writable: true
  })

  try {
    render(
      <StrictMode>
        <TooltipProvider>
          <AgentHookNotices />
          <Toaster />
        </TooltipProvider>
      </StrictMode>
    )

    // Hidden notice dismissed unseen never counts, even if the window wakes before the toast unmounts.
    await act(async () => notify({ kind: 'on', source: 'first_launch', agent: 'claude' }))
    await screen.findByText('Live agent status is on')
    expect(tracked).toEqual([])
    await act(async () => {
      useAppStore.setState({
        settings: { ...getDefaultSettings('/qa'), agentStatusHooksEnabled: false }
      })
      visibility = 'visible'
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(tracked).toEqual([])
    await waitFor(() => expect(screen.queryByText('Live agent status is on')).toBeNull())

    // Hidden notice that stays open until the window wakes counts once across visibility changes.
    visibility = 'hidden'
    await act(async () => notify({ kind: 'on', source: 'switched_to_terminal' }))
    await screen.findByText('Live agent status is on')
    expect(tracked).toEqual([])
    await setVisibility('visible')
    await setVisibility('hidden')
    await setVisibility('visible')
    expect(tracked).toEqual([
      { name: 'agent_hook_notice', props: { action: 'shown', source: 'switched_to_terminal' } }
    ])
  } finally {
    if (originalVisibility) {
      Object.defineProperty(document, 'visibilityState', originalVisibility)
    } else {
      Reflect.deleteProperty(document, 'visibilityState')
    }
  }
})
