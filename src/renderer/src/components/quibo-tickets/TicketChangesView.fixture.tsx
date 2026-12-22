import type {
  QuiboChangedFile,
  QuiboTicketChanges,
  QuiboTicketDiagrams
} from '../../../../shared/quibo/ticket-changes'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { TicketChangesView } from './TicketChangesView'
import { TicketPage } from './TicketPage'
import type { TicketChangesState } from './use-ticket-changes'

const HEAD = '4f2a9c1d7e3b5a6088c4d2e1f0a9b8c7d6e5f401'
const NEXT_HEAD = 'b81e07f3a2c4d5e6978801a2b3c4d5e6f7081920'
const PR = 'https://github.com/acme/shop/pull/40'

const file = (path: string, added: number | null, removed: number | null): QuiboChangedFile => ({
  path,
  added,
  removed
})
const files = [
  file('src/checkout/cart-session.ts', 84, 12),
  file('src/checkout/sign-in-merge.ts', 61, 0),
  file('src/checkout/cart-session.test.ts', 45, 3),
  file('src/checkout/index.ts', 2, 1),
  file('src/api/carts/merge.ts', 38, 6),
  file('src/ui/cart/CartBadge.tsx', 9, 4),
  file('public/cart "new" [v2].png', null, null),
  file('README.md', 4, 0)
]
const ready: Extract<QuiboTicketChanges, { status: 'ready' }> = {
  status: 'ready',
  source: 'pull-request',
  base: 'main',
  headOid: HEAD,
  files
}
const diagrams: QuiboTicketDiagrams = {
  headOid: HEAD,
  base: 'main',
  createdAt: '2026-01-01T00:00:00.000Z',
  agentLabel: 'Claude',
  partial: false,
  files,
  sequence: `sequenceDiagram
  actor Shopper
  participant SignIn as Sign-in page
  participant Merge as sign-in-merge
  participant API as carts/merge
  Shopper->>SignIn: Sign in with a full cart
  SignIn->>Merge: mergeCart(guestCart, user)
  Merge->>API: POST /carts/merge
  API-->>Merge: Merged cart
  Merge-->>SignIn: Store cart id in the session
  SignIn-->>Shopper: Checkout with the same items`,
  beforeAfter: `flowchart LR
  subgraph before["Before"]
    b1["Guest cart"] --> b2["Sign in"] --> b3["Empty cart"]
  end
  subgraph after["After"]
    a1["Guest cart"] --> a2["Sign in"] --> a3["sign-in-merge"] --> a4["Same items in the cart"]
  end`
}
const made = { run: { state: 'idle' as const }, diagrams }

function Sample({
  prUrl = PR,
  ...state
}: Partial<TicketChangesState> & { prUrl?: string | null }): React.JSX.Element {
  // Fixed, because diagrams draw after the frame is measured; `showEnd` captures the rest.
  return (
    <div className="flex" style={{ height: 860 }}>
      <TicketPage
        ticket={{
          id: 'T-101',
          title: 'Checkout page keeps the cart after sign-in',
          status: 'Review',
          description: ''
        }}
        initialTab="changes"
        onBack={() => {}}
        changes={
          <TicketChangesView
            state={{
              changes: ready,
              diagrams: { run: { state: 'idle' }, diagrams: null },
              running: false,
              posting: false,
              posted: null,
              make: () => {},
              post: () => {},
              ...state
            }}
            prUrl={prUrl}
            onOpenUrl={() => {}}
          />
        }
      />
    </div>
  )
}

function Outdated(): React.JSX.Element {
  return (
    <Sample
      changes={{ ...ready, source: 'workspace', base: 'origin/main', headOid: NEXT_HEAD }}
      diagrams={made}
    />
  )
}

async function showEnd(frame: HTMLElement): Promise<void> {
  while (frame.querySelectorAll('.mermaid-block > svg, .mermaid-error').length < 3) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  frame.querySelector('[data-testid="quibo-ticket-changes"]')?.lastElementChild?.scrollIntoView()
}

export const notMade = defineFixture({ width: 960, render: () => <Sample /> })
export const running = defineFixture({ width: 960, render: () => <Sample running /> })
export const readyToPost = defineFixture({
  width: 960,
  interact: showEnd,
  render: () => <Sample diagrams={made} />
})
export const doesNotParse = defineFixture({
  width: 960,
  interact: showEnd,
  render: () => (
    <Sample
      diagrams={{
        ...made,
        diagrams: {
          ...diagrams,
          sequence: 'sequenceDiagram\n  Shopper ->>\n  <img src=x onerror=1>'
        }
      }}
    />
  )
})
export const outdatedTop = defineFixture({ width: 960, render: () => <Outdated /> })
export const outdated = defineFixture({
  width: 960,
  interact: showEnd,
  render: () => <Outdated />
})
export const noPullRequest = defineFixture({
  width: 960,
  interact: showEnd,
  render: () => (
    <Sample
      prUrl={null}
      changes={{ ...ready, source: 'workspace', base: 'origin/main' }}
      diagrams={made}
    />
  )
})
export const failed = defineFixture({
  width: 960,
  render: () => (
    <Sample
      diagrams={{
        run: { state: 'failed', error: 'The agent did not answer with two diagrams.' },
        diagrams: null
      }}
    />
  )
})
export const posted = defineFixture({
  width: 960,
  interact: showEnd,
  render: () => (
    <Sample diagrams={made} posted={{ ok: true, url: `${PR}#issuecomment-1`, updated: true }} />
  )
})
export const folderWithoutGit = defineFixture({
  width: 960,
  render: () => <Sample prUrl={null} changes={{ status: 'nothing-to-compare', reason: 'no-git' }} />
})
