import { defineFixture } from '../../component-fixtures/component-fixture'
import { FRAME, noop, StartPage } from './start-page-fixture-form'
import { ITEMS } from './start-page-fixture-data'

export const sourcesOpen = defineFixture({
  ...FRAME,
  render: () => (
    <div className="pt-[320px]">
      <StartPage initialMenu={{ kind: 'search', query: '' }} />
    </div>
  ),
  interact: () => new Promise((resolve) => setTimeout(resolve, 800))
})
export const addOpen = defineFixture({
  ...FRAME,
  render: () => (
    <div className="pt-[320px]">
      <StartPage initialMenu={{ kind: 'add', attach: noop }} />
    </div>
  ),
  interact: () => new Promise((resolve) => setTimeout(resolve, 800))
})
export const sourceTyped = defineFixture({
  ...FRAME,
  render: () => (
    <div className="pt-[320px]">
      <StartPage />
    </div>
  ),
  interact: async () => {
    document.querySelector<HTMLElement>('[data-native-chat-prompt-editor]')?.focus()
    document.execCommand('insertText', false, 'Review #cart')
    await new Promise((resolve) => setTimeout(resolve, 800))
  }
})
export const sourcePicked = defineFixture({
  ...FRAME,
  render: () => (
    <StartPage
      initialTask="Review #87393 and check the empty state"
      smartNameSelection={{
        kind: 'github-pr',
        label: '#87393 Show an error when GitHub labels cannot be loaded'
      }}
    />
  )
})
export const sourcesOpenNarrow = defineFixture({ ...sourcesOpen, width: 332 })
export const folderSourcesOpen = defineFixture({
  ...FRAME,
  render: () => (
    <div className="pt-[320px]">
      <StartPage selectedRepoIsGit={false} initialMenu={{ kind: 'search', query: '' }} />
    </div>
  )
})
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
const openIssues = async (): Promise<void> => {
  await wait(500)
  document.querySelector<HTMLElement>('[cmdk-item][data-value="issues"]')?.click()
  await wait(700)
}
const issuesPage = (fetchWorkItems: () => Promise<typeof ITEMS>): typeof addOpen =>
  defineFixture({
    ...addOpen,
    store: { ...FRAME.store, fetchWorkItems },
    interact: openIssues
  })
export const issuesOpen = defineFixture(issuesPage(async () => ITEMS))
export const issuesBlocked = defineFixture(
  issuesPage(async () =>
    ITEMS.map((item) => (item.number === 1188 ? { ...item, openBlockerCount: 1 } : item))
  )
)
export const issuesEmpty = defineFixture(issuesPage(async () => []))
export const issuesLoading = defineFixture(issuesPage(() => new Promise(() => {})))
let searching = false
export const issuesSearching = defineFixture({
  ...issuesPage(() => (searching ? new Promise(() => {}) : Promise.resolve(ITEMS))),
  setup: () => {
    searching = false
  },
  interact: async () => {
    await openIssues()
    searching = true
    document.execCommand('insertText', false, 'cart')
    await wait(900)
  }
})
export const typedSearching = defineFixture({
  ...sourceTyped,
  store: issuesSearching.store,
  setup: issuesSearching.setup,
  interact: async () => {
    document.querySelector<HTMLElement>('[data-native-chat-prompt-editor]')?.focus()
    document.execCommand('insertText', false, 'Review #cart')
    await wait(800)
    searching = true
    document.execCommand('insertText', false, 's')
    await wait(900)
    document.querySelector<HTMLElement>('[data-start-page-source-menu] [cmdk-item]')?.click()
    await wait(100)
  }
})
export const issuesFailed = defineFixture(issuesPage(() => Promise.reject(new Error('offline'))))
export const issuesNoMatch = defineFixture({
  ...issuesEmpty,
  interact: async () => {
    await openIssues()
    document.execCommand('insertText', false, 'cart badge')
    await wait(700)
  }
})
export const issuesNoClosed = defineFixture({
  ...issuesEmpty,
  interact: async () => {
    await openIssues()
    document
      .querySelector<HTMLElement>(
        '[data-start-page-source-menu] [data-slot="button"][data-size="xs"]'
      )
      ?.click()
    await wait(700)
  }
})
export const typedNoMatch = defineFixture({
  ...sourceTyped,
  store: { ...FRAME.store, fetchWorkItems: async () => [] }
})
