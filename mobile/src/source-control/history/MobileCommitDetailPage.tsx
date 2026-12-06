import { useEffect, useMemo, useRef, useState } from 'react'
import type { HostInstance } from 'react-native'
import { ChevronLeft, Copy, ExternalLink, MoreHorizontal } from 'lucide-react-native'
import { NavBar } from '../../components/nav-bar/NavBar'
import type { ActionSheetAction } from '../../components/sheets/ActionSheetModal'
import { ScrollView, View } from '../../ui/primitives'
import { Text } from '../../ui/components/Text'
import { Button } from '../../ui/components/Button'
import { IconButton } from '../../ui/components/IconButton'
import { ListRow } from '../../ui/components/ListRow'
import { ListSection } from '../../ui/components/ListSection'
import { Menu } from '../../ui/components/Menu'
import { Spinner } from '../../ui/components/Progress'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { translate } from '../../i18n/mobile-i18n'
import { useClipboardWriter } from '../../platform/clipboard/clipboard'
import { triggerError } from '../../platform/haptics/haptics'
import { openExternalLink } from '../../platform/external-links/external-link'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../../transport/connection/connection-state'
import { gitCommitCompareRead, gitRemoteCommitUrlRead } from '../git/mobile-git-read-operations'
import type { MobileGitChangedFile } from '../branches/git-compare-reply-schema'
import type { MobileGitHistoryItem } from './git-history-reply-schema'
import { buildMobileCommitDetail } from './mobile-git-history'
import { CommitLineStat } from './MobileCommitListRows'
import { GitFileRow } from '../changes/MobileSourceControlFileRows'
import { SourceControlSectionHeader } from '../changes/SourceControlSectionHeader'

// Room under the last row.
const PAGE_END_SPACE = 16

// A failed refresh keeps the files already shown and adds its error.
type FilesState = { files: MobileGitChangedFile[] | null; error: string | null }

type Props = {
  client: RpcClient | null
  connState: ConnectionState
  worktreeId: string
  commit: MobileGitHistoryItem
  bottomInset: number
  onBack: () => void
  // Opens a file in the shared diff screen; rows stay inert when the host offers none.
  onOpenFile?: (filePath: string) => void
}

function isGitHubUrl(url: string): boolean {
  try {
    return new URL(url).hostname === 'github.com'
  } catch {
    return false
  }
}

export function MobileCommitDetailPage({
  client,
  connState,
  worktreeId,
  commit,
  bottomInset,
  onBack,
  onOpenFile
}: Props) {
  const t = useMobileTranslation()
  const clipboard = useClipboardWriter()
  const moreRef = useRef<HostInstance>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [files, setFiles] = useState<FilesState>({ files: null, error: null })
  const [filesReload, setFilesReload] = useState(0)
  const [webUrl, setWebUrl] = useState<string | null>(null)
  const locale = useMobileUiLocale()
  const detail = useMemo(
    () => buildMobileCommitDetail(commit, t, intlLocaleFor(locale)),
    [commit, t, locale]
  )
  const connected = client !== null && connState === 'connected'

  useEffect(() => {
    if (!client || connState !== 'connected') {
      return
    }
    let stale = false
    setFiles((prev) => ({ files: prev.files, error: null }))
    void gitCommitCompareRead
      .request(client, { worktree: `id:${worktreeId}`, commitId: commit.id })
      .then((reply) => {
        const compared = gitCommitCompareRead.interpret(reply)
        if (!stale) {
          setFiles({ files: compared.entries, error: null })
        }
      })
      .catch((err) => {
        if (!stale) {
          setFiles((prev) => ({
            files: prev.files,
            error:
              err instanceof Error
                ? err.message
                : translate(
                    'sourceControl.gitHistoryList.loadFilesFailed',
                    'Unable to load commit files'
                  )
          }))
        }
      })
    return () => {
      stale = true
    }
  }, [client, connState, commit.id, filesReload, worktreeId])

  useEffect(() => {
    if (!client || connState !== 'connected') {
      return
    }
    let stale = false
    void gitRemoteCommitUrlRead
      .request(client, { worktree: `id:${worktreeId}`, sha: commit.id })
      .then((reply) => {
        const url = gitRemoteCommitUrlRead.interpret(reply)
        if (!stale) {
          setWebUrl(url)
        }
      })
      // No remote, a provider without commit pages, or an older host: the item stays hidden.
      .catch(() => {})
    return () => {
      stale = true
    }
  }, [client, connState, commit.id, worktreeId])

  const actions: ActionSheetAction[] = [
    {
      id: 'copy-sha',
      label: t('sourceControl.commitDetail.copySha', 'Copy SHA'),
      icon: Copy,
      onPress: () => {
        void clipboard.writeText(commit.id).catch(triggerError)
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
    // A grouped page, so the facts card reads in light mode too.
    <View className="flex-1 bg-background-grouped">
      <NavBar
        grouped
        leading={
          <IconButton
            icon={ChevronLeft}
            onPress={onBack}
            accessibilityLabel={t('sourceControl.commitDetail.back', 'Back to commits')}
          />
        }
        title={t('sourceControl.commitDetail.title', 'Commit')}
        subtitle={shortId}
        trailing={
          // The menu anchors to a host view; IconButton takes no ref.
          <View ref={moreRef} collapsable={false}>
            <IconButton
              icon={MoreHorizontal}
              onPress={() => setMenuOpen(true)}
              accessibilityLabel={t('sourceControl.commitDetail.more', 'More commit actions')}
            />
          </View>
        }
      />
      <Menu
        visible={menuOpen}
        anchorRef={moreRef}
        groups={[actions]}
        onClose={() => setMenuOpen(false)}
      />
      <ScrollView contentContainerStyle={{ paddingBottom: PAGE_END_SPACE + bottomInset }}>
        <View className="gap-0.5 px-4 pt-4 pb-2">
          <Text variant="title" selectable>
            {detail.subject}
          </Text>
          {detail.body ? (
            <Text variant="subhead" tone="muted" selectable>
              {detail.body}
            </Text>
          ) : null}
        </View>
        <ListSection first>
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
              value={
                commit.pushed
                  ? t('sourceControl.commitDetail.onOrigin', 'On origin')
                  : t('sourceControl.commitDetail.notPushed', 'Not pushed')
              }
            />
          ) : null}
        </ListSection>
        <SourceControlSectionHeader
          grouped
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
          <View className="items-start gap-2 px-8 pb-2">
            <Text variant="footnote" tone="muted">
              {files.error}
            </Text>
            {connected ? (
              <Button
                label={t('common.retry', 'Retry')}
                variant="secondary"
                size="sm"
                accessibilityLabel={t(
                  'sourceControl.gitHistoryList.retryFiles',
                  'Retry commit files'
                )}
                onPress={() => setFilesReload((value) => value + 1)}
              />
            ) : null}
          </View>
        ) : null}
        {loadedFiles === null ? (
          files.error !== null ? null : connected ? (
            <View className="items-center py-4">
              <Spinner />
            </View>
          ) : (
            <Text variant="footnote" tone="muted" className="px-8 py-2">
              {t('common.waitingForHost', 'Waiting for host…')}
            </Text>
          )
        ) : loadedFiles.length === 0 ? (
          <Text variant="footnote" tone="muted" className="px-8 py-2">
            {t('sourceControl.gitHistoryList.noFileChanges', 'No file changes')}
          </Text>
        ) : (
          <View className="mx-4 overflow-hidden rounded-lg bg-card">
            {loadedFiles.map((file, index) => (
              <GitFileRow
                key={file.path}
                status={file.status ?? 'modified'}
                path={file.path}
                added={file.added}
                removed={file.removed}
                disabled={!onOpenFile}
                onPage
                separator={index < loadedFiles.length - 1}
                onPress={() => onOpenFile?.(file.path)}
                accessibilityLabel={file.path}
              />
            ))}
          </View>
        )}
      </ScrollView>
    </View>
  )
}
