import { deepStrictEqual, ok } from 'node:assert'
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

async function checkToolbarEnter({ page, calls, settle }) {
  const enter = page.getByRole('button', { name: 'Enter', exact: true })
  const sends = []
  calls.on('terminal.send', (params) => sends.push({ text: params.text, enter: params.enter }))
  const report = (name, value) => console.log(`[toolbar-enter] ${name} ${JSON.stringify(value)}`)

  deepStrictEqual(await enter.count(), 1)
  deepStrictEqual(await page.getByRole('button', { name: 'History', exact: true }).count(), 0)
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme })
    await settle()
    const icon = await enter.evaluate((key) => {
      const svg = key.querySelector('svg')
      const box = svg.getBoundingClientRect()
      const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
      const { stroke, opacity, visibility } = getComputedStyle(svg)
      const target = key.getBoundingClientRect()
      return {
        text: key.textContent,
        paths: [...svg.querySelectorAll('path')].map((path) => path.getAttribute('d')),
        icon: [box.x, box.y, box.width, box.height],
        target: [target.x, target.y, target.width, target.height],
        hitsKey: key.contains(hit),
        style: { stroke, opacity, visibility }
      }
    })
    report(`icon-${colorScheme}`, icon)
    deepStrictEqual(icon.text, '')
    deepStrictEqual(icon.icon.slice(2), [20, 20])
    deepStrictEqual(icon.target.slice(2), [38, 38])
    deepStrictEqual(icon.paths, ['M20 4v7a4 4 0 0 1-4 4H4', 'm9 10-5 5 5 5'])
    ok(icon.hitsKey)
    const clip = { x: 0, y: Math.floor(icon.target[1]) - 8, width: 390, height: 54 }
    report(`png-${colorScheme}`, (await page.screenshot({ clip })).toString('base64'))
  }

  await enter.tap()
  await page.waitForTimeout(1000)
  report('tap', sends)
  deepStrictEqual(sends, [{ text: '\r', enter: false }])

  await page.getByRole('button', { name: 'Control', exact: true }).tap()
  await enter.tap()
  await page.waitForTimeout(1000)
  report('ctrl-tap', sends.slice(1))
  deepStrictEqual(sends.length, 2)
}

export const MOBILE_WEB_SESSION_SCENARIOS = [
  {
    id: 'home-session-terminal',
    routes: ['/h/[hostId]', '/h/[hostId]/session/[worktreeId]'],
    initialRoute: { pathname: '/h/mock-host' },
    contextOptions: { hasTouch: true },
    async run(ctx) {
      const { page, post, calls, subscriptions, connection } = ctx
      const readyKey = page.getByRole('button', { name: 'Escape', disabled: false })
      await page.getByText('manta-1', { exact: true }).click()
      await readyKey.waitFor()
      await checkToolbarEnter(ctx)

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
      await page.getByRole('button', { name: 'Enter', exact: true, disabled: true }).waitFor()
      console.log('[toolbar-enter] disabled-while-reconnecting true')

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
