import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { PR_REVIEW_STATE_KEYS } from './source-control-header-fixture-layout'
import { COMMIT, Panel, panelWidth, type Scenario } from './source-control-header-fixture-panel'

const LONG_BRANCH = 'someone/very-long-branch-name-for-the-onboarding-flow-v2'

function variants(scenario: Scenario) {
  return {
    narrow: defineFixture({ width: panelWidth(240), render: () => <Panel {...scenario} /> }),
    standard: defineFixture({ width: panelWidth(264), render: () => <Panel {...scenario} /> }),
    minimum: defineFixture({ width: panelWidth(220), render: () => <Panel {...scenario} /> }),
    wide: defineFixture({ width: panelWidth(400), render: () => <Panel {...scenario} /> })
  }
}

const behind = variants({ behind: 45 })
export const behindMinimum = behind.minimum
export const behindNarrow = behind.narrow
export const behindStandard = behind.standard
export const behindWide = behind.wide

const upToDate = variants({})
export const upToDateMinimum = upToDate.minimum
export const upToDateNarrow = upToDate.narrow
export const upToDateStandard = upToDate.standard
export const upToDateWide = upToDate.wide

const prOpen = variants({ review: 'open', ahead: 3 })
export const prOpenMinimum = prOpen.minimum
export const prOpenNarrow = prOpen.narrow
export const prOpenStandard = prOpen.standard
export const prOpenWide = prOpen.wide

const longBranch = variants({ branch: LONG_BRANCH, behind: 128, ahead: 3, review: 'open' })
export const longBranchMinimum = longBranch.minimum
export const longBranchNarrow = longBranch.narrow
export const longBranchStandard = longBranch.standard
export const longBranchWide = longBranch.wide

const longBranchCreate = variants({ branch: LONG_BRANCH, behind: 128 })
export const longBranchCreatePrMinimum = longBranchCreate.minimum
export const longBranchCreatePrNarrow = longBranchCreate.narrow
export const longBranchCreatePrWide = longBranchCreate.wide

const detached = variants({ detached: true, review: null, behind: 2 })
export const detachedMinimum = detached.minimum
export const detachedNarrow = detached.narrow
export const detachedStandard = detached.standard
export const detachedWide = detached.wide

const remoteOldHost = variants({ behind: 4, graphSupported: false })
export const remoteOldHostNarrow = remoteOldHost.narrow
export const remoteOldHostWide = remoteOldHost.wide

const rebasingLong = variants({ rebasing: 'feature/very-long-example-branch-name-for-testing' })
export const rebasingLongMinimum = rebasingLong.minimum
export const rebasingLongWide = rebasingLong.wide
const rebasingShort = variants({ rebasing: 'feature/ledger' })
export const rebasingShortMinimum = rebasingShort.minimum
export const rebasingShortWide = rebasingShort.wide

export const compareLoading = defineFixture({
  width: panelWidth(264),
  render: () => <Panel compare="loading" />
})
export const compareFailed = defineFixture({
  width: panelWidth(264),
  render: () => <Panel compare="error" />
})
export const nothingToShow = defineFixture({
  width: panelWidth(264),
  render: () => <Panel clean lines={null} review={null} />
})
export const creatingPr = defineFixture({
  width: panelWidth(240),
  render: () => <Panel review="creating" behind={45} />
})
export const createPrDisabled = defineFixture({
  width: panelWidth(264),
  render: () => <Panel review="disabled" />
})
export const unlinkedPr = defineFixture({
  width: panelWidth(264),
  render: () => <Panel review="unlinked" />
})
const filterOpen = variants({ filterExpanded: true, filterQuery: 'settings', behind: 45 })
export const filterOpenMinimum = filterOpen.minimum
export const filterOpenNarrow = filterOpen.narrow
export const filterOpenStandard = filterOpen.standard
export const filterOpenWide = filterOpen.wide

export const filterActive = defineFixture({
  width: panelWidth(240),
  render: () => <Panel filterQuery="settings" behind={45} />
})

const uncommitted = variants({ scope: { kind: 'uncommitted' }, behind: 45 })
export const uncommittedMinimum = uncommitted.minimum
export const uncommittedNarrow = uncommitted.narrow
export const uncommittedStandard = uncommitted.standard
export const uncommittedWide = uncommitted.wide

const folderCard = variants({ layout: 'folderCard', filterExpanded: true, filterQuery: 'settings' })
export const treeView = defineFixture({
  width: panelWidth(264),
  render: () => <Panel scope={{ kind: 'uncommitted' }} behind={45} viewMode="tree" />
})

export const folderCardMinimum = folderCard.minimum
export const folderCardNarrow = folderCard.narrow
export const folderCardStandard = folderCard.standard
export const folderCardWide = folderCard.wide

const noGit = variants({ layout: 'noGit', filterExpanded: true, filterQuery: 'settings' })
export const noGitMinimum = noGit.minimum
export const noGitNarrow = noGit.narrow
export const noGitStandard = noGit.standard
export const noGitWide = noGit.wide

export const commitScope = defineFixture({
  width: panelWidth(240),
  render: () => (
    <Panel
      scope={{ kind: 'commit', commit: COMMIT, pickedBaseOid: 'b1', pickedFromBranchPage: true }}
    />
  )
})
function openOverflowMenu(frame: HTMLElement): void {
  frame
    .querySelector('button[aria-label="More source control actions"]')
    ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
}
export const overflowOpen = defineFixture({
  width: panelWidth(264),
  render: () => <Panel behind={45} />,
  interact: openOverflowMenu
})
export const overflowOpenGraphUnsupported = defineFixture({
  width: panelWidth(264),
  render: () => <Panel behind={45} graphSupported={false} />,
  interact: openOverflowMenu
})

export const prReviewStates = defineFixture({
  width: panelWidth(280),
  render: () => (
    <div className="flex flex-col divide-y divide-border bg-sidebar text-foreground">
      {PR_REVIEW_STATE_KEYS.map((key) => (
        <div key={key}>
          <div className="px-3 pt-1 text-[10px] font-mono text-muted-foreground">{key}</div>
          <Panel review={key} ahead={2} clean headerOnly />
        </div>
      ))}
    </div>
  )
})

export const prOpenFailureMinimum = defineFixture({
  width: panelWidth(220),
  render: () => <Panel branch={LONG_BRANCH} behind={128} ahead={3} review="openFailure" />
})
export const prOpenFailure = defineFixture({
  width: panelWidth(264),
  render: () => <Panel review="openFailure" ahead={2} />
})
export const folderCardPrOpenFailure = defineFixture({
  width: panelWidth(264),
  render: () => <Panel layout="folderCard" review="openFailure" ahead={2} />
})
