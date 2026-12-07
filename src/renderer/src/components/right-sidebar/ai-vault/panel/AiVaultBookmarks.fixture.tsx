import { defineFixture } from '../../../../component-fixtures/component-fixture'
import AiVaultPanel from './AiVaultPanel'
import type {
  AiVaultAgent,
  AiVaultSession
} from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  AI_VAULT_BOOKMARKS_UPDATE_REQUIRED,
  mutateAiVaultBookmarkState,
  type AiVaultBookmarkState
} from '../../../../../../shared/ai-vault/bookmarks/ai-vault-bookmarks'
import { resetAiVaultSessionBookmarksForTests } from '../scope/ai-vault-session-bookmarks'
import { openAiVaultBookmarkNoteDialog } from '../session-actions/AiVaultBookmarkNoteDialog'
import { ConfirmationDialogProvider } from '../../../dismiss/confirmation/confirmation-dialog'
import { Toaster } from '../../../ui/sonner'

type SeedSession = {
  id: string
  agent: AiVaultAgent
  title: string
  cwd: string
  preview: string
  minutesAgo: number
}

const SEEDS: SeedSession[] = [
  {
    id: 'checkout-retry',
    agent: 'claude',
    title: 'Retry failed card payments with backoff',
    cwd: '/repos/storefront',
    preview: 'Retries now back off at 2, 4 and 8 seconds and stop on a declined card.',
    minutesAgo: 12
  },
  {
    id: 'invoice-pdf',
    agent: 'codex',
    title: 'Render invoice PDFs on the server',
    cwd: '/repos/billing',
    preview: 'The PDF renders from the same template the email uses.',
    minutesAgo: 95
  },
  {
    id: 'search-index',
    agent: 'omp',
    title: 'Rebuild the search index without downtime',
    cwd: '/repos/storefront',
    preview: 'The new index builds beside the old one and swaps in one step.',
    minutesAgo: 60 * 26
  },
  {
    id: 'flaky-e2e',
    agent: 'claude',
    title: 'Fix the flaky checkout E2E test',
    cwd: '/repos/storefront',
    preview: 'The test waited on a toast that sometimes closed before the assertion.',
    minutesAgo: 60 * 50
  },
  {
    id: 'tax-rules',
    agent: 'codex',
    title: 'Plan VAT rules for EU customers',
    cwd: '/repos/billing',
    preview: 'Three options, from a rate table to a tax provider.',
    minutesAgo: 60 * 24 * 9
  }
]

const BOOKMARKED = new Set(['checkout-retry', 'search-index', 'tax-rules'])
const NOTES: Record<string, string> = {
  'checkout-retry': 'Ask Dana before shipping: backoff caps at 8 s'
}
const NOW = Date.UTC(2026, 11, 4, 12, 0)

function seedSession(seed: SeedSession): AiVaultSession {
  const updatedAt = new Date(NOW - seed.minutesAgo * 60_000).toISOString()
  return {
    id: `local:${seed.agent}:${seed.id}:/sessions/${seed.id}.jsonl`,
    executionHostId: 'local',
    agent: seed.agent,
    sessionId: seed.id,
    title: seed.title,
    cwd: seed.cwd,
    branch: 'main',
    model: null,
    filePath: `/sessions/${seed.id}.jsonl`,
    codexHome: null,
    createdAt: updatedAt,
    updatedAt,
    modifiedAt: updatedAt,
    messageCount: 12,
    totalTokens: 0,
    previewMessages: [
      { role: 'user', text: seed.title, timestamp: updatedAt },
      { role: 'assistant', text: seed.preview, timestamp: updatedAt }
    ],
    queuedMessageCount: 0,
    subagentTranscriptCount: 0,
    resumeCommand: `${seed.agent} --resume ${seed.id}`,
    subagent: null
  }
}

/** A host whose bookmark read fails with `bookmarked`, e.g. an older one that keeps none. */
function seedHistory(bookmarked: ReadonlySet<string> | Error): () => void {
  return () => {
    resetAiVaultSessionBookmarksForTests()
    const sessions = SEEDS.map(seedSession)
    window.api.aiVault.listSessions = async () => ({
      sessions,
      issues: [],
      scannedAt: new Date(NOW).toISOString()
    })
    if (bookmarked instanceof Error) {
      window.api.ui.getAiVaultBookmarks = () => Promise.reject(bookmarked)
      return
    }
    // The host's list, as the desktop's main process keeps it.
    let state: AiVaultBookmarkState = {
      bookmarks: sessions
        .filter((session) => bookmarked.has(session.sessionId))
        .map((session, index) => ({
          agent: session.agent,
          sessionId: session.sessionId,
          cwd: session.cwd,
          bookmarkedAt: NOW - index,
          ...(NOTES[session.sessionId] ? { note: NOTES[session.sessionId] } : {})
        }))
    }
    window.api.ui.getAiVaultBookmarks = async () => state
    window.api.ui.mutateAiVaultBookmarks = async (mutation) => {
      state = mutateAiVaultBookmarkState(state, mutation, NOW)
      return state
    }
  }
}

function settle(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  setTimeout(resolve, ms)
  return promise
}

function pickScope(label: string): (frame: HTMLElement) => Promise<void> {
  return async (frame) => {
    const segment = [...frame.querySelectorAll<HTMLElement>('[role="radio"]')].find(
      (item) => item.getAttribute('title') === label
    )
    segment?.click()
    await settle(300)
  }
}

function panel(): React.JSX.Element {
  return (
    <ConfirmationDialogProvider>
      <div className="h-[640px]">
        <AiVaultPanel />
        <Toaster toastOptions={{ className: 'font-sans text-sm' }} />
      </div>
    </ConfirmationDialogProvider>
  )
}

/** All scope: bookmarked rows keep a filled mark; the focused row shows its hover actions. */
export const allScope = defineFixture({
  width: 380,
  setup: seedHistory(BOOKMARKED),
  render: panel,
  interact: async (frame) => {
    await pickScope('All')(frame)
    const toggle = frame.querySelector<HTMLElement>(
      '[data-testid="ai-vault-session-bookmark"][aria-pressed="false"]'
    )
    toggle?.focus()
  }
})

export const bookmarksScope = defineFixture({
  width: 380,
  setup: seedHistory(BOOKMARKED),
  render: panel,
  interact: pickScope('Bookmarks')
})

export const bookmarksScopeEmpty = defineFixture({
  width: 380,
  setup: seedHistory(new Set()),
  render: panel,
  interact: pickScope('Bookmarks')
})

/** Removing a bookmark in the Bookmarks scope drops the row at once. */
export const removeFromBookmarks = defineFixture({
  width: 380,
  setup: seedHistory(BOOKMARKED),
  render: panel,
  interact: async (frame) => {
    await pickScope('Bookmarks')(frame)
    frame
      .querySelector<HTMLElement>('[data-testid="ai-vault-session-bookmark"][aria-pressed="true"]')
      ?.click()
    await settle(400)
  }
})

/** A narrow sidebar: the icon-only Bookmarks segment leaves room for the text scopes. */
export const bookmarksScopeNarrow = defineFixture({
  width: 300,
  setup: seedHistory(BOOKMARKED),
  render: panel,
  interact: pickScope('Bookmarks')
})

export const rowMenu = defineFixture({
  width: 380,
  setup: seedHistory(BOOKMARKED),
  render: panel,
  interact: async (frame) => {
    await pickScope('All')(frame)
    frame
      .querySelector<HTMLElement>('[data-testid="ai-vault-session-more-actions"]')
      ?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
    await settle(200)
  }
})

/** A bookmarked row with a note: the note sits under the title, and the menu edits it. */
export const noteRowMenu = defineFixture({
  width: 380,
  setup: seedHistory(BOOKMARKED),
  render: panel,
  interact: async (frame) => {
    await pickScope('Bookmarks')(frame)
    frame
      .querySelector<HTMLElement>('[data-testid="ai-vault-session-more-actions"]')
      ?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
    await settle(200)
  }
})

/** Editing a note: the dialog starts from the note the host keeps. */
export const editNote = defineFixture({
  width: 380,
  setup: seedHistory(BOOKMARKED),
  render: panel,
  interact: async (frame) => {
    await pickScope('Bookmarks')(frame)
    openAiVaultBookmarkNoteDialog(seedSession(SEEDS[0]))
    await settle(300)
  }
})

/** Paired with an older host that keeps no bookmarks: no row toggles, and the scope says why. */
export const bookmarksHostTooOld = defineFixture({
  width: 380,
  setup: seedHistory(new Error(AI_VAULT_BOOKMARKS_UPDATE_REQUIRED)),
  render: panel,
  interact: pickScope('Bookmarks')
})

/** The host didn't answer the first read: the scope offers a retry instead of loading forever. */
export const bookmarksLoadFailed = defineFixture({
  width: 380,
  setup: seedHistory(new Error('Not connected')),
  render: panel,
  interact: pickScope('Bookmarks')
})
