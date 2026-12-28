import { once } from 'node:events'
import { MOBILE_WEB_PAGE_ROUTES } from '../../build/mobile-web-app/mobile-web-page-routes.mjs'

const DEFAULT_WORKTREE_ID = 'repo-1::/tmp/orca-mobile-repro/orca/worktrees/manta-1'
const FORKED_WORKTREE_ID = 'repo-1::/tmp/orca-mobile-repro/orca/worktrees/forks'

const SECOND_WORKTREE_ID = 'repo-1::/tmp/orca-mobile-repro/orca/worktrees/narwhal-2'
const encodedDefaultWorktree = encodeURIComponent(DEFAULT_WORKTREE_ID)
const encodedSecondWorktree = encodeURIComponent(SECOND_WORKTREE_ID)
const encodedForkedWorktree = encodeURIComponent(FORKED_WORKTREE_ID)

/** Routes without a dev mock handler in mobile/scripts/mock-server-* yet. */
export const MOBILE_WEB_SESSION_WAIVERS = new Map([
  ['/h/[hostId]/automations', 'No dev mock RPC handler for automations yet'],
  ['/h/[hostId]/mcp', 'No dev mock RPC handler for MCP servers yet'],
  ['/h/[hostId]/review/[worktreeId]', 'No dev mock RPC handler for PR/MR review yet'],
  ['/h/[hostId]/group/[groupId]', 'No dev mock RPC handler for bot group rooms yet'],
  ['/h/[hostId]/shared/[environmentId]', 'No dev mock RPC handler for shared agents yet'],
  [
    '/h/[hostId]/shared/[environmentId]/[sessionId]',
    'No dev mock RPC handler for shared agent chats yet'
  ]
])

/** Quoting a reply, whole or in part, must never lose what is already typed. */
async function quoteIntoDraft({ page, post, settle }, reply) {
  const visible = (locator) => locator.locator('visible=true').first()
  const button = (name) => visible(page.getByRole('button', { name, exact: true }))
  const field = visible(page.locator('.ProseMirror'))
  const draftHolds = async (text) => {
    await settle()
    // The field draws each line of the draft as one paragraph, blank lines included.
    const held = (await field.locator(':scope > p').allTextContents()).join('\n')
    if (held !== text) {
      throw new Error(`Draft holds ${JSON.stringify(held)}, not ${JSON.stringify(text)}`)
    }
  }
  const openSheet = async (text) => {
    await visible(page.getByText(text)).click({ delay: 800 })
    await button('Select text').waitFor()
    await settle()
  }
  const selectWords = async (words) => {
    await openSheet(reply)
    await button('Select text').click()
    await button('Close').waitFor()
    await settle()
    // The Select text screen is the last drawn copy of the reply.
    await page
      .getByText(reply)
      .last()
      .evaluate((node, wanted) => {
        const text = node.firstChild
        const start = text.data.indexOf(wanted)
        getSelection().setBaseAndExtent(text, start, text, start + wanted.length)
      }, words)
    await button('Quote').waitFor()
  }

  const bothQuoted = `typed first\n\n> ${reply}\n\n> 请调高内存上限\n\n`
  await field.click()
  await field.pressSequentially('typed first')
  await openSheet(reply)
  await button('Quote').click()
  await button('Select text').waitFor({ state: 'detached' })
  await draftHolds(`typed first\n\n> ${reply}\n\n`)

  await selectWords('请调高内存上限')
  await button('Quote').click()
  await button('Close').waitFor({ state: 'detached' })
  await draftHolds(bothQuoted)

  await selectWords('OOMKilled')
  await post({ type: 'back' })
  await button('Close').waitFor({ state: 'detached' })
  await draftHolds(bothQuoted)

  await openSheet('why is my deploy failing?')
  if (await button('Quote').count()) {
    throw new Error('Your own message offers Quote')
  }
  await post({ type: 'back' })
  await button('Select text').waitFor({ state: 'detached' })
}

async function cycleReconnect(ctx, waitForAfterReconnect) {
  await ctx.post({
    type: 'state',
    connection: { ...ctx.connection, state: 'reconnecting', reconnectAttempt: 1 }
  })
  await ctx.settle()
  const pending = waitForAfterReconnect?.()
  await ctx.post({
    type: 'state',
    connection: { ...ctx.connection, generation: ctx.nextGeneration() }
  })
  if (pending) {
    await pending
  }
  await ctx.settle()
}

export const MOBILE_WEB_SESSION_SCENARIOS = [
  {
    id: 'home-session-terminal',
    routes: ['/h/[hostId]', '/h/[hostId]/session/[worktreeId]'],
    initialRoute: { pathname: '/h/mock-host' },
    async run(ctx) {
      const { page, post, calls, subscriptions, connection } = ctx
      const readyKey = page.getByRole('button', { name: 'Escape', disabled: false })
      await page.getByText('manta-1', { exact: true }).click()
      await readyKey.waitFor()

      const tabs = subscriptions.get('session.tabs.subscribe')
      if (!tabs) {
        throw new Error('session.tabs.subscribe did not open')
      }
      await post({
        type: 'event',
        id: tabs.id,
        seq: tabs.nextSeq(),
        payload: {
          ...tabs.lastPayload,
          snapshotVersion: (tabs.lastPayload.snapshotVersion ?? 0) + 1,
          tabs: tabs.lastPayload.tabs.map((tab) => ({ ...tab, title: 'renamed-tab' }))
        }
      })
      await page.getByRole('button', { name: 'renamed-tab' }).waitFor()

      await post({
        type: 'state',
        connection: { ...connection, state: 'reconnecting', reconnectAttempt: 1 }
      })
      await page.getByRole('button', { name: 'Escape', disabled: true }).waitFor()

      const terminalResubscribed = once(calls, 'terminal.subscribe')
      await post({
        type: 'state',
        connection: { ...connection, generation: ctx.nextGeneration() }
      })
      await terminalResubscribed
      await readyKey.waitFor()
    }
  },
  {
    id: 'session-native-chat',
    routes: ['/h/[hostId]/session/[worktreeId]'],
    initialRoute: {
      pathname: `/h/mock-host/session/${encodedDefaultWorktree}`,
      params: { name: 'manta-1' }
    },
    initialStorage: { 'orca:defaultSessionView': 'chat' },
    mockOptions: { nativeChat: { enabled: true, chatAgent: 'omp' } },
    async run(ctx) {
      const { page, post, calls, subscriptions } = ctx
      await page.getByText('why is my deploy failing?').waitFor()
      await page
        .getByText('The API pod is crash-looping. Check its logs with kubectl logs.')
        .waitFor()

      const chat = subscriptions.get('nativeChat.subscribe')
      const reply = 'Confirmed OOMKilled in pod describe output. 请调高内存上限。'
      if (!chat) {
        throw new Error('nativeChat.subscribe did not open')
      }
      await post({
        type: 'event',
        id: chat.id,
        seq: chat.nextSeq(),
        payload: {
          type: 'appended',
          messages: [
            {
              id: 'omp-5',
              role: 'assistant',
              blocks: [{ type: 'text', text: reply }],
              timestamp: Date.now(),
              source: 'transcript'
            }
          ]
        }
      })
      await page.getByText(reply).waitFor()
      await quoteIntoDraft(ctx, reply)

      await cycleReconnect(ctx, () => once(calls, 'nativeChat.subscribe'))
      await page.getByText('why is my deploy failing?').waitFor()
    }
  },
  {
    // React Compiler once kept the first reading, so an open chat never said why its connection was lost.
    id: 'session-outage-reason',
    routes: ['/h/[hostId]/session/[worktreeId]'],
    initialRoute: {
      pathname: `/h/mock-host/session/${encodedDefaultWorktree}`,
      params: { name: 'manta-1' }
    },
    initialStorage: { 'orca:defaultSessionView': 'chat' },
    mockOptions: { nativeChat: { enabled: true, chatAgent: 'omp' } },
    async run(ctx) {
      const { page } = ctx
      const shown = (text) => page.getByText(text, { exact: true }).locator('visible=true').first()
      const post = (connection) =>
        ctx.post({ type: 'state', connection: { ...ctx.connection, ...connection } })
      const lost = {
        state: 'reconnecting',
        lastConnectedAt: Date.now(),
        activePath: 'relay',
        pendingPath: null
      }
      // Said once, in the header; the composer says what it means for the message.
      const saidOnce = async (reason) => {
        await shown(reason).waitFor({ timeout: 2_000 })
        const said = await page.getByText(reason).locator('visible=true').count()
        if (said !== 1) {
          throw new Error(`"${reason}" is on the page ${said} times`)
        }
        // The header's button holds it, so a screen reader that lands there hears it.
        await page.getByRole('button', { name: reason }).waitFor({ timeout: 2_000 })
        await shown('Sends when Mock Mac is back').waitFor({ timeout: 2_000 })
        const nudged = once(ctx.calls, 'notify.foreground')
        await page.getByRole('button', { name: 'Reconnect', exact: true }).click()
        const [{ reason: nudge }] = await nudged
        if (nudge !== 'app-resume') {
          throw new Error(`Reconnect asked the shell for "${nudge}"`)
        }
      }
      await shown('why is my deploy failing?').waitFor()

      // Relay's word on the computer itself does not wait, on a page that saw no outage before.
      await post({ ...lost, reconnectAttempt: 1, relayHostReachability: 'host-offline' })
      await saidOnce('Mock Mac is offline')
      await post({ reconnectAttempt: 0 })
      await shown('Mock Mac is offline').waitFor({ state: 'detached' })
      // Past the hold after an outage, in which the next drop would count as the same one.
      await page.waitForTimeout(3_500)

      // Quick failures warn of nothing for five seconds, and then once.
      const lostAt = Date.now()
      await post({ ...lost, reconnectAttempt: 4, relayHostReachability: 'unreachable' })
      while (Date.now() - lostAt < 4_500) {
        for (const warning of ["Can't reach Relay", "Can't connect", 'Mock Mac is offline']) {
          if (await page.getByText(warning).count()) {
            throw new Error(`"${warning}" shows ${Date.now() - lostAt} ms after a drop`)
          }
        }
        await page.waitForTimeout(100)
      }
      await saidOnce("Can't reach Relay")
    }
  },
  {
    // A document replacing a lost one rebuilds the stack its shell held.
    id: 'session-stack-restore',
    routes: ['/h/[hostId]/session/[worktreeId]', '/h/[hostId]/tasks'],
    initialRoute: {
      pathname: `/h/mock-host/session/${encodedDefaultWorktree}`,
      // The shell also names the last place as `open`; the rebuilt stack must not open it a second time.
      params: {
        name: 'manta-1',
        open: `/h/mock-host/session/${encodedSecondWorktree}?name=narwhal-2`
      },
      trail: [
        `/h/mock-host/session/${encodedDefaultWorktree}?name=manta-1`,
        '/h/mock-host/tasks',
        `/h/mock-host/session/${encodedSecondWorktree}?name=narwhal-2`
      ]
    },
    async run(ctx) {
      const { page } = ctx
      const shown = (name) => page.getByText(name, { exact: true }).locator('visible=true').first()
      await shown('narwhal-2').waitFor()
      await page
        .getByRole('button', { name: 'Back to worktrees' })
        .locator('visible=true')
        .first()
        .click()
      await shown('narwhal-2').waitFor({ state: 'detached' })
      // The screen in between, which `open` alone would skip.
      await page.getByText('Fix mobile bundle boot').waitFor()
    }
  },
  {
    // A stack with an entry this document cannot open is dropped whole, and the last place still reopens.
    id: 'session-stack-restore-fallback',
    routes: ['/h/[hostId]/session/[worktreeId]'],
    initialRoute: {
      pathname: `/h/mock-host/session/${encodedDefaultWorktree}`,
      params: {
        name: 'manta-1',
        open: `/h/mock-host/session/${encodedSecondWorktree}?name=narwhal-2`
      },
      trail: [
        `/h/mock-host/session/${encodedDefaultWorktree}?name=manta-1`,
        '/h/other-host/tasks',
        `/h/mock-host/session/${encodedSecondWorktree}?name=narwhal-2`
      ]
    },
    async run(ctx) {
      const { page } = ctx
      const shown = (name) => page.getByText(name, { exact: true }).locator('visible=true').first()
      await shown('narwhal-2').waitFor()
      await page
        .getByRole('button', { name: 'Back to worktrees' })
        .locator('visible=true')
        .first()
        .click()
      await shown('manta-1').waitFor()
      await shown('narwhal-2').waitFor({ state: 'detached' })
    }
  },
  {
    // A chat or link opened from a chat replaces it in place, so only a saved step leads Back to it.
    id: 'session-chat-to-chat-back',
    routes: ['/h/[hostId]', '/h/[hostId]/session/[worktreeId]'],
    initialRoute: { pathname: '/h/mock-host' },
    mockOptions: { forkedChats: true },
    allowedUnknownMethods: [
      'agentSession.commands',
      'agentSession.modelCatalog',
      'agentSession.options',
      'orchestration.workerDockRead'
    ],
    async run(ctx) {
      const { page, post } = ctx
      const visible = (locator) => locator.locator('visible=true').first()
      const chat = (sessionId) => visible(page.getByText(`This is ${sessionId}`, { exact: true }))
      const shows = async (sessionId, left) => {
        await chat(sessionId).waitFor()
        await chat(left).waitFor({ state: 'detached' })
        await ctx.settle()
      }
      await visible(page.getByText('forks', { exact: true })).click()
      await chat('chat-fork').waitFor()

      await visible(page.getByRole('link', { name: 'Annotate capabilities' })).click()
      await shows('chat-original', 'chat-fork')
      // Either label: without the step the button still leaves, and the first chat never shows.
      await visible(page.getByRole('button', { name: /^Back( to worktrees)?$/ })).click()
      await shows('chat-fork', 'chat-original')

      await visible(page.getByRole('button', { name: 'From Claude Chat' })).click()
      await shows('chat-unnamed-fork', 'chat-fork')
      // The app's edge swipe and Android Back both reach the page as this frame.
      await post({ type: 'back' })
      await shows('chat-fork', 'chat-unnamed-fork')

      const linkTab = visible(page.getByText('Showing on Mock Laptop', { exact: true }))
      const openLink = async () => {
        await visible(page.getByText('Pull request 12', { exact: true })).click()
        await linkTab.waitFor()
        await chat('chat-fork').waitFor({ state: 'detached' })
        await ctx.settle()
      }
      const showsChatAgain = async () => {
        await chat('chat-fork').waitFor()
        await linkTab.waitFor({ state: 'detached' })
        await ctx.settle()
      }
      await openLink()
      await visible(page.getByRole('button', { name: /^Back( to worktrees)?$/ })).click()
      await showsChatAgain()
      await openLink()
      await post({ type: 'back' })
      await showsChatAgain()

      await post({ type: 'back' })
      await visible(page.getByText('forks', { exact: true })).waitFor()
      await chat('chat-fork').waitFor({ state: 'detached' })
    }
  },
  {
    // An item's chat replaces the bot's chat in place, so only a saved step leads Back to the item.
    id: 'session-item-chat-back',
    routes: ['/h/[hostId]', '/h/[hostId]/session/[worktreeId]', '/h/[hostId]/items/[worktreeId]'],
    initialRoute: {
      pathname: '/h/mock-host/session/folder%3Ascout',
      params: { name: 'Scout' },
      trail: ['/h/mock-host', '/h/mock-host/session/folder%3Ascout?name=Scout']
    },
    mockOptions: { forkedChats: true, botItems: true },
    allowedUnknownMethods: [
      'agentSession.commands',
      'agentSession.modelCatalog',
      'agentSession.options',
      'bots.access.list',
      'bots.activity',
      'bots.chatTree',
      'bots.composio.status',
      'bots.tools.list',
      'folderWorkspace.list',
      'orchestration.workerDockRead',
      'worktree.lineageList'
    ],
    async run(ctx) {
      const { page, post } = ctx
      const visible = (locator) => locator.locator('visible=true').first()
      const button = (name) => visible(page.getByRole('button', { name }))
      const botChat = visible(page.getByText('This is chat-fork', { exact: true }))
      const itemChat = visible(page.getByText('This is chat-original', { exact: true }))
      const row = button(/^#7 Fix the labels/)
      const itemBack = button('Back to Items')
      const comment = visible(page.getByText('Check the footer too', { exact: true }))
      const shows = async (now, left) => {
        await now.waitFor()
        await left.waitFor({ state: 'detached' })
        await ctx.settle()
      }
      const openItem = async () => {
        await button(/^Items$/).click()
        await shows(row, botChat)
        await row.click()
        await shows(itemBack, row)
      }
      const openItemChat = async () => {
        await visible(page.getByText('Label review', { exact: true })).click()
        await shows(itemChat, itemBack)
      }
      await botChat.waitFor()

      await openItem()
      await visible(page.getByRole('textbox', { name: 'Add a comment…' })).click()
      await page.keyboard.type('Check the footer too')
      await comment.waitFor()
      await openItemChat()
      // Either label: without the step the button still leaves, and the item never shows.
      await button(/^Back( to worktrees)?$/).click()
      await shows(itemBack, itemChat)
      await comment.waitFor()
      await itemBack.click()
      await shows(row, itemBack)
      await button(/^Back$/).click()
      await shows(botChat, row)

      // The app's edge swipe and Android Back both reach the page as this frame.
      await openItem()
      await openItemChat()
      await post({ type: 'back' })
      await shows(itemBack, itemChat)
      await post({ type: 'back' })
      await shows(row, itemBack)
      await post({ type: 'back' })
      await shows(botChat, row)
      await post({ type: 'back' })
      await shows(visible(page.getByText('forks', { exact: true })), botChat)
    }
  },
  {
    // A delete pressed while the computer is away must send nothing, then work on a deliberate retry.
    id: 'workspace-delete',
    routes: ['/h/[hostId]'],
    initialRoute: { pathname: '/h/mock-host' },
    // As a computer from before the ignored-files check answers.
    allowedUnknownMethods: ['git.atRiskLocalFiles'],
    async run(ctx) {
      const { page, post, calls, connection } = ctx
      const visible = (locator) => locator.locator('visible=true')
      const row = visible(page.getByText('manta-1', { exact: true })).first()
      const confirm = visible(page.getByText(/^Delete "manta-1" \(/))
      const press = (name) =>
        visible(page.getByText(name, { exact: true }))
          .last()
          .click()
      const answered = []
      calls.on('repo.hooks', () => answered.push('repo.hooks'))
      calls.on('worktree.rm', () => answered.push('worktree.rm'))
      const openConfirm = async () => {
        const box = await row.boundingBox()
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
        await page.mouse.down()
        await visible(page.getByText('Rename', { exact: true })).waitFor()
        await page.mouse.up()
        await ctx.settle()
        await press('Delete')
        await confirm.waitFor()
        await ctx.settle()
      }
      const expectAnswered = (expected, when) => {
        const got = answered.join()
        if (got !== expected) {
          throw new Error(`${when}: expected "${expected}", the computer answered "${got}"`)
        }
      }

      await visible(page.getByText('narwhal-2', { exact: true }))
        .first()
        .waitFor()
      await openConfirm()
      await press('Cancel')
      await confirm.waitFor({ state: 'detached' })
      await press('Delete')
      await confirm.waitFor()

      await post({
        type: 'state',
        connection: { ...connection, state: 'reconnecting', reconnectAttempt: 1 }
      })
      await ctx.settle()
      await press('Delete')
      const unreachable = visible(page.getByText("Couldn't reach the desktop. Try again."))
      await unreachable.waitFor()
      await press('OK')
      await unreachable.waitFor({ state: 'detached' })
      await post({
        type: 'state',
        connection: { ...connection, generation: ctx.nextGeneration() }
      })
      await ctx.settle()
      await row.waitFor()
      expectAnswered('', 'after Cancel and an offline press')

      await openConfirm()
      const listed = once(calls, 'worktree.rm').then(() => once(calls, 'worktree.ps'))
      await press('Delete')
      await listed
      await ctx.settle()
      await row.waitFor({ state: 'detached' })
      await visible(page.getByText('narwhal-2', { exact: true }))
        .first()
        .waitFor()
      expectAnswered('repo.hooks,worktree.rm', 'after the retry')
    }
  },
  {
    id: 'tasks',
    routes: ['/h/[hostId]/tasks'],
    initialRoute: { pathname: '/h/mock-host/tasks' },
    async run(ctx) {
      const { page, calls } = ctx
      await page.getByText('Fix mobile bundle boot').waitFor()
      await page.getByText('Add offline retry notice').waitFor()

      // Force a search/filter re-render through the Tasks hook chain (catches #51418).
      const searchInput = page.locator('input').first()
      await searchInput.fill('401')
      await searchInput.press('Enter')
      await page.getByText('Add offline retry notice').waitFor({ state: 'hidden' })
      await page.getByText('Fix mobile bundle boot').waitFor()
      await searchInput.fill('')
      await searchInput.press('Enter')
      await page.getByText('Add offline retry notice').waitFor()

      await cycleReconnect(ctx, () => once(calls, 'status.get'))
      await page.getByText('Fix mobile bundle boot').waitFor()
    }
  },
  {
    id: 'files',
    routes: ['/h/[hostId]/files/[worktreeId]'],
    initialRoute: {
      pathname: `/h/mock-host/files/${encodedDefaultWorktree}`,
      params: { name: 'manta-1' }
    },
    async run(ctx) {
      const { page } = ctx
      await page.getByText('README.md', { exact: true }).waitFor()
      await page.getByText('src', { exact: true }).click()
      await page.getByText('app.ts', { exact: true }).waitFor()
      await cycleReconnect(ctx)
      await page.getByText('app.ts', { exact: true }).waitFor()
    }
  },
  {
    id: 'files-preview',
    routes: ['/h/[hostId]/files/preview/[worktreeId]'],
    initialRoute: {
      pathname: `/h/mock-host/files/preview/${encodedDefaultWorktree}`,
      params: { relativePath: 'README.md', name: 'README.md', worktreeName: 'manta-1' }
    },
    async run(ctx) {
      const { page } = ctx
      await page.getByText('This markdown file is served by the mock desktop.').waitFor()
      await cycleReconnect(ctx)
      await page.getByText('This markdown file is served by the mock desktop.').waitFor()
    }
  },
  {
    id: 'source-control',
    routes: ['/h/[hostId]/source-control/[worktreeId]'],
    initialRoute: {
      pathname: `/h/mock-host/source-control/${encodedDefaultWorktree}`,
      params: { name: 'manta-1' }
    },
    async run(ctx) {
      const { page, calls } = ctx
      await page.getByText('middleware.ts').waitFor()
      await page.getByText('jwt.ts').waitFor()
      await cycleReconnect(ctx, () => once(calls, 'git.status'))
      await page.getByText('middleware.ts').waitFor()
    }
  },
  {
    id: 'accounts',
    routes: ['/h/[hostId]/accounts'],
    initialRoute: { pathname: '/h/mock-host/accounts' },
    async run(ctx) {
      const { page, calls } = ctx
      await page.getByText('Example Team').waitFor()
      await cycleReconnect(ctx, () => once(calls, 'accounts.subscribe'))
      await page.getByText('Example Team').waitFor()
    }
  },
  {
    id: 'agent-history',
    routes: ['/h/[hostId]/agent-history/[worktreeId]'],
    initialRoute: {
      pathname: `/h/mock-host/agent-history/${encodedForkedWorktree}`,
      params: { name: 'forks' }
    },
    mockOptions: { forkedChats: true },
    async run(ctx) {
      const { page, calls } = ctx
      await page.getByText('Annotate capabilities').first().waitFor()
      await page.getByText('Plan the migration').first().waitFor()
      await cycleReconnect(ctx, () => once(calls, 'aiVault.listSessions'))
      await page.getByText('Annotate capabilities').first().waitFor()
    }
  },
  {
    id: 'new-workspace',
    routes: ['/h/[hostId]/new-workspace'],
    initialRoute: { pathname: '/h/mock-host/new-workspace' },
    async run(ctx) {
      const { page } = ctx
      await page.getByText('orca', { exact: true }).first().waitFor()
      await cycleReconnect(ctx)
      await page.getByText('orca', { exact: true }).first().waitFor()
    }
  }
]

export function assertRouteCoverageCompleteness() {
  const declared = new Set(MOBILE_WEB_PAGE_ROUTES.map((route) => route.pathname))
  const covered = new Set(MOBILE_WEB_SESSION_SCENARIOS.flatMap((scenario) => scenario.routes))
  const waived = new Set(MOBILE_WEB_SESSION_WAIVERS.keys())
  const problems = []

  for (const pathname of declared) {
    if (!covered.has(pathname) && !waived.has(pathname)) {
      problems.push(`Declared route has neither a scenario nor a waiver: ${pathname}`)
    }
    if (covered.has(pathname) && waived.has(pathname)) {
      problems.push(`Declared route is both covered and waived: ${pathname}`)
    }
  }
  for (const pathname of covered) {
    if (!declared.has(pathname)) {
      problems.push(`Scenario references undeclared route: ${pathname}`)
    }
  }
  for (const pathname of waived) {
    if (!declared.has(pathname)) {
      problems.push(`Waiver references undeclared route: ${pathname}`)
    }
  }
  if (problems.length > 0) {
    throw new Error(`Mobile web route coverage check failed:\n${problems.join('\n')}`)
  }
}
