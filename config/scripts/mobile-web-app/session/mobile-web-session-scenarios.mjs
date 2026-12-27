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
  ['/h/[hostId]/items/[worktreeId]', 'No dev mock RPC handler for bot items yet'],
  ['/h/[hostId]/group/[groupId]', 'No dev mock RPC handler for bot group rooms yet'],
  ['/h/[hostId]/shared/[environmentId]', 'No dev mock RPC handler for shared agents yet'],
  [
    '/h/[hostId]/shared/[environmentId]/[sessionId]',
    'No dev mock RPC handler for shared agent chats yet'
  ]
])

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

// Temporary: presses the real queue of a chat at its usage limit. Removed before merge.
const MINUTE_MS = 60_000
const REFUSED = 'Your message was not sent. Claude hit its usage limit.'
const UNUSED_CHAT_METHODS =
  'accountUsage agents commands createSupport currentRequests history item liveTextShown mcp modelCatalog options release reveal sendRecorded'
    .split(' ')
    .map((name) => `agentSession.${name}`)

const limitedQueueScenario = (width) => {
  const resetsAt = Date.now() + 5 * MINUTE_MS
  const mine = ['one', 'two', 'three'].map((id) => ({ id, text: `Test ${id}` }))
  const mail = { id: 'mail', text: 'Two snapshots changed.', mail: true }
  const many = Array.from({ length: 20 }, (_, n) => ({ id: `m${n}`, text: `Queued ${n + 1}` }))
  const limited = {
    resetsAt,
    continueAt: resetsAt + 5 * MINUTE_MS,
    queued: [mine[0], mail, mine[1], mine[2]],
    seen: []
  }
  const log = (step, detail) => console.log(`[queue-at-limit ${width}] ${step}: ${detail}`)
  const expect = (step, actual, wanted) => {
    log(step, JSON.stringify(actual))
    if (JSON.stringify(actual) !== JSON.stringify(wanted)) {
      throw new Error(`${step}: got ${JSON.stringify(actual)}, wanted ${JSON.stringify(wanted)}`)
    }
  }
  const scenario = {
    id: `queue-at-limit-${width}`,
    colorScheme: 'dark',
    routes: ['/h/[hostId]/session/[worktreeId]'],
    initialRoute: {
      pathname: `/h/mock-host/session/${encodedDefaultWorktree}`,
      params: { name: 'manta-1' }
    },
    mockOptions: { limitedQueue: limited },
    allowedUnknownMethods: [...UNUSED_CHAT_METHODS, 'orchestration.workerDockRead'],
    async run({ page, settle }) {
      const button = (name) =>
        page.getByRole('button', { name, exact: true }).locator('visible=true')
      const inRows = (name) =>
        page.getByTestId('queued-card-row').getByRole('button', { name, exact: true })
      const text = (words) => page.getByText(words, { exact: true }).first()
      const show = async (queued) => {
        limited.queued = queued
        limited.publish()
        await text(queued.at(-1).text).waitFor()
        await settle()
      }
      const refusal = async (press) => {
        // One notice at a time: let the last one clear, so this press shows its own.
        await text(REFUSED).waitFor({ state: 'hidden' })
        limited.seen.length = 0
        await press()
        log('Refusal', await text(REFUSED).innerText())
        await settle()
      }
      const sendNow = async (row, id) => {
        await inRows('More actions').nth(row).click()
        await refusal(() => text('Send now').click())
        expect(`Send now in the menu of ${id}`, limited.seen, [{ method: 'Send now', ids: [id] }])
      }
      const picture = async (name) => {
        const at = process.argv.indexOf('--artifacts-dir')
        if (at !== -1) {
          // Sheets slide in.
          await page.waitForTimeout(600)
          await page.screenshot({ path: `${process.argv[at + 1]}/${width}-${name}.png` })
        }
      }
      const openDeleteAll = async () => {
        limited.seen.length = 0
        await button('Delete all').click()
        await text('3 queued messages').waitFor()
        await settle()
      }
      const closedWithoutDeleting = async (step) => {
        await text('3 queued messages').waitFor({ state: 'hidden' })
        await settle()
        expect(`Deleted by ${step}`, limited.seen, [])
      }
      const confirmDeleteAll = async (queue) => {
        await openDeleteAll()
        await picture(`delete-all-asks-${queue.replaceAll(' ', '-')}`)
        expect(`Deleted before the confirm, ${queue}`, limited.seen, [])
        await text('Delete all').click()
        await text('Test one').waitFor({ state: 'detached' })
        await text('3 queued messages').waitFor({ state: 'hidden' })
        await settle()
        const deleted = limited.seen.flatMap(({ ids }) => ids).toSorted()
        expect(`Delete all deleted, ${queue}`, deleted, ['one', 'three', 'two'])
        const left = limited.queued.map(({ id }) => id)
        expect(`Left in the queue, ${queue}`, left, ['mail'])
      }
      const measure = async (name, target = button(name)) => {
        const { x, y, width: w, height } = await target.first().boundingBox()
        log(`Position of ${name}`, JSON.stringify([x, y, w, height].map(Math.round)))
        if (x < 0 || x + w > width) {
          throw new Error(`${name} is outside the ${width} wide screen`)
        }
        return { w, height }
      }

      await page.setViewportSize({ width, height: 874 })
      await text('Test one').waitFor()
      await settle()
      if (width === 402) {
        await openDeleteAll()
        await picture('delete-all-asks-dark')
        await page.mouse.click(width / 2, 200)
        await closedWithoutDeleting('closing the dark sheet')
      }
      scenario.colorScheme = 'light'
      await page.clock.install()
      await page.goto(new URL('/', page.url()).href)
      await text('Test one').waitFor()
      await settle()
      expect('Send icons at the limit', await inRows('Send now').count(), 0)
      expect('Delete all buttons at the limit', await button('Delete all').count(), 1)
      expect('Send all works with agent mail queued', await button('Send all').isEnabled(), false)
      await text('A queued message must be delivered separately.').waitFor()
      const until = new Date(limited.continueAt)
      const day = until.toDateString() === new Date().toDateString() ? {} : { weekday: 'short' }
      const time = until.toLocaleString('en', { ...day, hour: 'numeric', minute: '2-digit' })
      const card = await page
        .getByText(/Session limit reached.*Resets/)
        .last()
        .innerText()
      const line = `Session limit reached Resets ${time}`
      expect('Limit card', card.replace(/\s+/g, ' '), line.replace(/\s+/g, ' '))
      await measure('Send all')
      await measure('More actions', inRows('More actions'))
      const trash = await measure('Delete all')
      expect('Delete all is at least 44 px', trash.w >= 44 && trash.height >= 44, true)
      await sendNow(0, 'one')
      await sendNow(1, 'mail')

      const mixed = limited.queued
      await openDeleteAll()
      await page.mouse.click(width / 2, 200)
      await closedWithoutDeleting('closing the sheet')
      const focused = await page.evaluate(() => document.activeElement?.ariaLabel ?? null)
      log('Focus after closing the sheet', focused)
      await openDeleteAll()
      await show([...mixed, { id: 'late', text: 'Arrived late' }])
      await closedWithoutDeleting('a message that arrived while the sheet was open')
      await show(mixed)
      await confirmDeleteAll('at the limit')
      limited.queuePause = { reason: 'stopped' }
      await show(mixed)
      await button('Resume sending the queued messages').waitFor()
      await picture('paused-queue')
      await inRows('More actions').first().click()
      await text('Send now').waitFor()
      await picture('paused-queue-menu-open')
      await page.mouse.click(width / 2, 200)
      await text('Send now').waitFor({ state: 'hidden' })
      await confirmDeleteAll('paused')
      await picture('after-delete-all-agent-mail-left')
      limited.queuePause = null

      await show(mine)
      await refusal(() => button('Send all').click())
      expect('Send all sent', limited.seen, [{ method: 'Send all', ids: ['one', 'two', 'three'] }])

      await show(many)
      await text('Queued 20').scrollIntoViewIfNeeded()
      expect('Messages after scrolling 20', await inRows('More actions').count(), 20)
      const last = await inRows('More actions').last().boundingBox()
      expect('Last message is on screen', last.y > 0 && last.y + last.height < 874, true)

      await show(mine)
      await page.clock.fastForward(6 * MINUTE_MS)
      await settle()
      expect('Send icons after the first reset', await inRows('Send now').count(), 0)
      await page.clock.fastForward(5 * MINUTE_MS)
      await inRows('Send now').nth(2).waitFor()
      expect('Send icons after the wait ends', await inRows('Send now').count(), 3)
      throw new Error('pictures saved, failing on purpose')
    }
  }
  return scenario
}

export const MOBILE_WEB_SESSION_SCENARIOS = [
  limitedQueueScenario(402),
  limitedQueueScenario(320),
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
              blocks: [{ type: 'text', text: 'Confirmed OOMKilled in pod describe output.' }],
              timestamp: Date.now(),
              source: 'transcript'
            }
          ]
        }
      })
      await page.getByText('Confirmed OOMKilled in pod describe output.').waitFor()

      await cycleReconnect(ctx, () => once(calls, 'nativeChat.subscribe'))
      await page.getByText('why is my deploy failing?').waitFor()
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
    // A chat opened from another chat replaces it in place, so only a saved step leads Back to the first.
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

      await post({ type: 'back' })
      await visible(page.getByText('forks', { exact: true })).waitFor()
      await chat('chat-fork').waitFor({ state: 'detached' })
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
