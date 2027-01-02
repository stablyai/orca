import { useMemo, useRef, useState } from 'react'
import { Pressable, ScrollView, Text, View, type HostInstance } from 'react-native'
import { ChevronLeft, Copy, ExternalLink, MoreHorizontal } from 'lucide-react-native'
import { NavBar } from '../../components/nav-bar/NavBar'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { PullDownMenu } from '../../components/nav-bar/PullDownMenu'
import type { ActionSheetAction } from '../../components/sheets/ActionSheetModal'
import { ListGroup, ListRow, SectionHeader } from '../../components/list/ListGroup'
import { layout, pressedStyle, radii, spacing, type, typography } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { useClipboardWriter } from '../../platform/clipboard/clipboard'
import { openExternalLink } from '../../platform/external-links/external-link'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { MobileGitHistoryItem } from './git-history-reply-schema'
import { buildMobileCommitDetail } from './mobile-git-history'
import { useMobileCommitReads } from './use-mobile-commit-reads'
import { CommitLineStat } from './MobileCommitListRows'
import { GitFileRow } from '../changes/MobileSourceControlFileRows'
import { failToast } from '../../components/feedback/fail-toast'
import { TransientToast, useTransientToast } from '../../components/feedback/TransientToast'
import { WaitSpinner } from '../../components/feedback/WaitSpinner'

type Props = {
  hostId: string
  client: RpcClient | null
  connState: ConnectionState
  worktreeId: string
  commit: MobileGitHistoryItem
  bottomInset: number
  onBack: () => void
  // Opens a file in the shared diff screen; rows stay inert when the host offers none.
  onOpenFile?: (filePath: string) => void
  /** The finger is on this file's row. */
  onPressInFile?: (filePath: string) => void
}

function isGitHubUrl(url: string): boolean {
  try {
    return new URL(url).hostname === 'github.com'
  } catch {
    return false
  }
}

export function MobileCommitDetailPage({
  hostId,
  client,
  connState,
  worktreeId,
  commit,
  bottomInset,
  onBack,
  onOpenFile,
  onPressInFile
}: Props) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const clipboard = useClipboardWriter()
  const { message: toast, showToast } = useTransientToast()
  const moreRef = useRef<HostInstance>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const locale = useMobileUiLocale()
  const detail = useMemo(
    () => buildMobileCommitDetail(commit, t, intlLocaleFor(locale)),
    [commit, t, locale]
  )
  const { connected, files, webUrl, retryFiles } = useMobileCommitReads({
    hostId,
    client,
    connState,
    worktreeId,
    commitId: commit.id
  })

  const actions: ActionSheetAction[] = [
    {
      id: 'copy-sha',
      label: t('sourceControl.commitDetail.copySha', 'Copy SHA'),
      icon: Copy,
      onPress: () => {
        void clipboard.writeText(commit.id).then(
          () => showToast(t('common.copied', 'Copied')),
          () => failToast(showToast, t('components.sourceCopyButton.couldNotCopy', "Couldn't copy"))
        )
      }
    },
    ...(webUrl
      ? [
          {
            id: 'open-web',
            label: isGitHubUrl(webUrl)
              ? t('sourceControl.commitDetail.openOnGitHub', 'Open on GitHub')
              : t('sourceControl.commitDetail.openOnWeb', 'Open on the web'),
            icon: ExternalLink,
            closeBeforePress: true,
            onPress: () => openExternalLink(webUrl)
          }
        ]
      : [])
  ]

  const loadedFiles = files.files
  const totals = loadedFiles
    ? loadedFiles.reduce(
        (sum, file) => ({
          added: sum.added + (file.added ?? 0),
          removed: sum.removed + (file.removed ?? 0)
        }),
        { added: 0, removed: 0 }
      )
    : null
  const shortId = commit.displayId ?? commit.id.slice(0, 7)

  return (
    <View style={styles.page}>
      <NavBar
        grouped
        leading={
          <NavBarButton
            icon={ChevronLeft}
            onPress={onBack}
            accessibilityLabel={t('sourceControl.commitDetail.back', 'Back to commits')}
          />
        }
        title={t('sourceControl.commitDetail.title', 'Commit')}
        subtitle={shortId}
        trailing={
          <NavBarButton
            ref={moreRef}
            icon={MoreHorizontal}
            active={menuOpen}
            onPress={() => setMenuOpen(true)}
            accessibilityLabel={t('sourceControl.commitDetail.more', 'More commit actions')}
          />
        }
      />
      <PullDownMenu
        visible={menuOpen}
        anchorRef={moreRef}
        groups={[actions]}
        onClose={() => setMenuOpen(false)}
      />
      <ScrollView
        contentContainerStyle={[styles.content, { paddingBottom: spacing.lg + bottomInset }]}
      >
        <Text style={styles.subject} selectable>
          {detail.subject}
        </Text>
        {detail.body ? (
          <Text style={styles.body} selectable>
            {detail.body}
          </Text>
        ) : null}
        <ListGroup style={styles.facts}>
          <ListRow
            key="author"
            title={t('sourceControl.commitDetail.author', 'Author')}
            value={detail.author}
          />
          {detail.date ? (
            <ListRow
              key="date"
              title={t('sourceControl.commitDetail.date', 'Date')}
              value={detail.date}
            />
          ) : null}
          {commit.pushed !== undefined ? (
            <ListRow
              key="status"
              title={t('sourceControl.commitDetail.status', 'Status')}
              accessory={
                <Text style={styles.status}>
                  {commit.pushed
                    ? t('sourceControl.commitDetail.onOrigin', 'On origin')
                    : t('sourceControl.commitDetail.notPushed', 'Not pushed')}
                </Text>
              }
            />
          ) : null}
        </ListGroup>
        <SectionHeader
          title={
            loadedFiles
              ? loadedFiles.length === 1
                ? t('sourceControl.commitDetail.files_one', '{{count}} file', { count: 1 })
                : t('sourceControl.commitDetail.files_other', '{{count}} files', {
                    count: loadedFiles.length
                  })
              : t('sourceControl.commitDetail.filesHeader', 'Files')
          }
          trailing={
            totals ? <CommitLineStat added={totals.added} removed={totals.removed} /> : undefined
          }
        />
        {/* A transport drop can carry an empty message; it is still a failure, so test for null. */}
        {files.error !== null ? (
          <View style={styles.errorBlock}>
            <Text style={styles.errorText}>{files.error}</Text>
            {connected ? (
              <Pressable
                style={({ pressed }) => [styles.retryButton, pressed && pressedStyle]}
                accessibilityRole="button"
                accessibilityLabel={t(
                  'sourceControl.gitHistoryList.retryFiles',
                  'Retry commit files'
                )}
                onPress={retryFiles}
              >
                <Text style={styles.retryText}>{t('common.retry', 'Retry')}</Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}
        {loadedFiles === null ? (
          files.error !== null ? null : connected ? (
            <WaitSpinner style={styles.loading} />
          ) : (
            <Text style={styles.note}>
              {t('common.waitingForHost', 'Waiting for your computer…')}
            </Text>
          )
        ) : loadedFiles.length === 0 ? (
          <Text style={styles.note}>
            {t('sourceControl.gitHistoryList.noFileChanges', 'No file changes')}
          </Text>
        ) : (
          <View style={styles.files}>
            {loadedFiles.map((file) => (
              <GitFileRow
                key={file.path}
                status={file.status ?? 'modified'}
                path={file.path}
                oldPath={file.oldPath}
                added={file.added}
                removed={file.removed}
                disabled={!onOpenFile}
                onPage
                onPressIn={() => onPressInFile?.(file.path)}
                onPress={() => onOpenFile?.(file.path)}
                accessibilityLabel={file.path}
              />
            ))}
          </View>
        )}
      </ScrollView>
      <TransientToast message={toast} bottomInset={bottomInset} />
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  // A grouped page, so the facts group reads in light mode too.
  page: { flex: 1, backgroundColor: colors.groupedPage },
  content: {},
  subject: {
    ...type.detailTitle,
    color: colors.textPrimary,
    paddingTop: spacing.md,
    paddingHorizontal: layout.screenInset
  },
  body: {
    ...type.body,
    color: colors.textSecondary,
    paddingTop: spacing.sm,
    paddingHorizontal: layout.screenInset
  },
  facts: { marginTop: spacing.md, marginHorizontal: layout.groupInset },
  status: { ...type.rowValue, color: colors.textSecondary },
  files: { paddingHorizontal: layout.screenInset },
  loading: { paddingVertical: spacing.lg },
  note: {
    color: colors.textMuted,
    fontSize: typography.metaSize,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.lg
  },
  errorText: { color: colors.textMuted, fontSize: typography.metaSize },
  errorBlock: { alignItems: 'flex-start', paddingHorizontal: spacing.lg },
  retryButton: {
    marginTop: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderRadius: radii.control,
    backgroundColor: colors.bgRaised
  },
  retryText: { color: colors.textPrimary, fontSize: typography.bodySize, fontWeight: '600' }
}))
