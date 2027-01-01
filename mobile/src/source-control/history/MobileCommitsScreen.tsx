import { memo, useCallback, useState, type ReactNode } from 'react'
import { SafeAreaView } from 'react-native-safe-area-context'
import { RouteShownContext, useRouteShown } from '../../navigation/route-shown'
import { useBackClaim } from '../../navigation/use-back-claim'
import { OptionPager, useOptionPager } from '../../components/bottom-drawer/BottomDrawer'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { MobileGitHistoryItem } from './git-history-reply-schema'
import { MobileCommitDetailPage } from './MobileCommitDetailPage'
import { commitFilesOpenKey, commitUrlOpenKey } from './use-mobile-commit-reads'
import { noteUserOpen } from '../../query/user-open-intent'
import type { MobileDiffFileTarget } from '../panel/use-mobile-source-control-openers'
import { MobileGitHistoryList, type MobileGitHistoryListProps } from './MobileGitHistoryList'

type OpenCommit = (commit: MobileGitHistoryItem) => void

type Props = Omit<MobileGitHistoryListProps, 'onOpenCommit'> & {
  // A docked panel owns its safe area; a full-screen pushed page pads under the status bar itself.
  embedded?: boolean
  // Set by a parent whose own commit page covers more than this list, e.g. the whole Source Control screen.
  onOpenCommit?: OpenCommit
  openDiffForFile?: (target: MobileDiffFileTarget) => void
  readDiffAhead?: (target: MobileDiffFileTarget) => void
}

// The branch's commits; a commit opens over them unless the parent hosts the commit page itself.
export const MobileCommitsScreen = memo(function MobileCommitsScreen({
  embedded = false,
  onOpenCommit,
  openDiffForFile,
  readDiffAhead,
  ...props
}: Props) {
  const styles = useThemedStyles(stylesSheet)
  // Only the pushed page covers the panel header; in today's Commits tab the panel already pads.
  // Each page pads under the status bar itself, so the commit's grouped grey reaches the top.
  const pushed = props.onBack !== undefined && !embedded
  // Remount per tree so another worktree's commits never show while the new ones load.
  const treeKey = `${props.hostId}\0${props.worktreeId}`
  const list = (open: OpenCommit) =>
    pushed ? (
      <SafeAreaView style={styles.fill} edges={['top']}>
        <MobileGitHistoryList key={treeKey} {...props} onOpenCommit={open} />
      </SafeAreaView>
    ) : (
      <MobileGitHistoryList key={treeKey} {...props} onOpenCommit={open} />
    )
  return onOpenCommit ? (
    list(onOpenCommit)
  ) : (
    // Remount per tree so another host's or worktree's open commit and pager slide never linger.
    <MobileCommitPageHost
      key={treeKey}
      hostId={props.hostId}
      client={props.client}
      connState={props.connState}
      worktreeId={props.worktreeId}
      bottomInset={props.bottomInset}
      padTop={pushed}
      openDiffForFile={openDiffForFile}
      readDiffAhead={readDiffAhead}
    >
      {list}
    </MobileCommitPageHost>
  )
})

// Pushes one commit's page over `children` with its own header, so it never sits under another one.
function MobileCommitPageHost({
  hostId,
  client,
  connState,
  worktreeId,
  bottomInset,
  padTop,
  openDiffForFile,
  readDiffAhead,
  children
}: {
  hostId: string
  client: RpcClient | null
  connState: ConnectionState
  worktreeId: string
  bottomInset: number
  // The page covers a screen-top header, so it pads under the status bar unless an ancestor already did.
  padTop: boolean
  openDiffForFile?: (target: MobileDiffFileTarget) => void
  readDiffAhead?: (target: MobileDiffFileTarget) => void
  children: (openCommit: OpenCommit) => ReactNode
}) {
  const styles = useThemedStyles(stylesSheet)
  const pager = useOptionPager<'commit'>()
  const { open, close } = pager
  const [commit, setCommit] = useState<MobileGitHistoryItem | null>(null)
  const commitOpen = pager.page === 'commit' && commit !== null
  const shown = useRouteShown()
  const [listCovered, setListCovered] = useState(false)
  const closeCommit = useCallback(() => {
    // The list is visible during the slide back, before the pager clears its page.
    setListCovered(false)
    close()
  }, [close])
  // Back closes an open commit before it leaves the screen, like the workspace options pages.
  useBackClaim(
    commitOpen
      ? () => {
          closeCommit()
          return true
        }
      : null
  )
  const openCommit = useCallback(
    (next: MobileGitHistoryItem) => {
      noteUserOpen(commitFilesOpenKey(worktreeId, next.id))
      noteUserOpen(commitUrlOpenKey(worktreeId, next.id))
      setListCovered(true)
      setCommit(next)
      open('commit')
    },
    [open, worktreeId]
  )
  const page =
    commitOpen && commit ? (
      <MobileCommitDetailPage
        key={`${worktreeId}\0${commit.id}`}
        hostId={hostId}
        client={client}
        connState={connState}
        worktreeId={worktreeId}
        commit={commit}
        bottomInset={bottomInset}
        onBack={closeCommit}
        onOpenFile={
          openDiffForFile
            ? (filePath) => openDiffForFile({ kind: 'commit', filePath, commitOid: commit.id })
            : undefined
        }
        onPressInFile={(filePath) =>
          readDiffAhead?.({ kind: 'commit', filePath, commitOid: commit.id })
        }
      />
    ) : null
  return (
    <OptionPager
      fill
      pager={pager}
      main={
        <RouteShownContext value={shown && !listCovered}>{children(openCommit)}</RouteShownContext>
      }
      page={
        page && padTop ? (
          <SafeAreaView style={styles.groupedFill} edges={['top']}>
            {page}
          </SafeAreaView>
        ) : (
          page
        )
      }
    />
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  fill: { flex: 1, backgroundColor: colors.bgBase },
  // The commit page is a grouped page.
  groupedFill: { flex: 1, backgroundColor: colors.groupedPage }
}))
