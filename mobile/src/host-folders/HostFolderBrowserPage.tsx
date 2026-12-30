// A folder picker on a paired computer, pushed inside a sheet: bot import's "Choose a folder", Add project's Open folder.
import { useEffect, useRef, useState } from 'react'
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, View } from 'react-native'
import { ArrowUp, Folder, FolderGit2, FolderOpen } from 'lucide-react-native'
import {
  MobileLoadErrorState,
  MobileStateButton,
  MobileStateDetails,
  MobileStateView
} from '../components/feedback/MobileStateView'
import { describeLoadError } from '../components/feedback/load-error-description'
import { LIST_LEADING_INSET, ListRow, SectionHeader } from '../components/list/ListGroup'
import { SheetHeader } from '../components/nav-bar/SheetHeader'
import { SheetPrimaryButton } from '../components/sheets/SheetPrimaryButton'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { feedback, radii, spacing } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { readHostDirectory, type HostDirectory } from './host-directory-read'
import { useBackClaim } from '../navigation/use-back-claim'
import {
  hostChildPath,
  hostFolderName,
  hostHomeRelativePath,
  hostParentPath,
  isHostDriveList
} from './host-folder-paths'

/** A folder picked on the computer: its path there, how it reads with `~`, and what's in it. */
export type HostFolder = {
  path: string
  /** As the header names it: `~` for home. */
  name: string
  /** The folder's own name, even for home. */
  baseName: string
  shown: string
  count: number
  /** Unknown (undefined) unless the browser asked the host to mark Git folders. */
  isGitRepo?: boolean
}

function shownEntries(directory: HostDirectory) {
  return directory.entries.filter((entry) => !entry.name.startsWith('.'))
}

export function HostFolderBrowserPage(props: {
  client: RpcClient | null
  hostLabel: string
  onBack: () => void
  onPick: (folder: HostFolder) => void
  /** The button's label for the folder showing; "Select folder" by default. */
  pickLabel?: (folder: HostFolder) => string
  /** Opened under home after it, when it exists (bot import's Downloads). */
  openChild?: string
  /** Where to start instead of home, such as a form's current value. */
  startPath?: string
  /** Ask the host which folders are Git repositories, for their icon and the pick label. */
  markGitRepos?: boolean
  /** The pick is running: the button spins and nothing else can be opened. */
  picking?: boolean
  /** Why picking the folder at `path` failed, shown above the button while that folder shows. */
  pickError?: { path: string; message: string } | null
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const { client, openChild, startPath, markGitRepos } = props
  // The start first, so Back from a deeper folder reaches it; the last one shows.
  const [stack, setStack] = useState<HostDirectory[]>([])
  const [home, setHome] = useState<string | null>(null)
  // `folder` is the path that failed to open, which Retry opens again.
  const [failure, setFailure] = useState<{
    error: unknown
    folder?: string
    mode?: 'push' | 'replace'
  } | null>(null)
  const [opening, setOpening] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  // Back past a folder still opening drops its answer.
  const navigation = useRef(0)
  useEffect(() => {
    // The previous client's paths must not be selectable during a new initial read.
    setStack([])
    setOpening(null)
    setFailure(null)
    if (!client) {
      return
    }
    let live = true
    const read = (path: string) => readHostDirectory(client, path, { markGitRepos })
    read('~').then(
      async (homeDirectory) => {
        const start = startPath
          ? await read(startPath).catch(() => null)
          : openChild
            ? await read(hostChildPath(homeDirectory, openChild)).catch(() => null)
            : null
        if (live) {
          setHome(homeDirectory.resolvedPath)
          // A start under home keeps home below it, so Back walks up to it.
          setStack(
            start && start.resolvedPath !== homeDirectory.resolvedPath
              ? [homeDirectory, start]
              : [homeDirectory]
          )
        }
      },
      (error: unknown) => live && setFailure({ error })
    )
    return () => {
      live = false
      navigation.current += 1
    }
  }, [client, attempt, markGitRepos, openChild, startPath])

  const current = stack.at(-1)
  const busy = opening !== null || props.picking === true
  const attemptedFolder = opening !== null || failure?.folder !== undefined
  const cancelNavigation = () => {
    navigation.current += 1
    setOpening(null)
    setFailure(null)
  }
  const back = () => {
    cancelNavigation()
    if (attemptedFolder) {
      return
    }
    if (stack.length > 1) {
      setStack(stack.slice(0, -1))
    } else {
      props.onBack()
    }
  }
  // Back abandons an attempted navigation before walking folder history or leaving the picker.
  useBackClaim(
    attemptedFolder || stack.length > 1
      ? () => {
          // Held while picking, so a refusal shows on the folder it names.
          if (!props.picking) {
            back()
          }
          return true
        }
      : null
  )
  // `replace` starts the stack over at `path`, so going up never piles listings behind it.
  const open = async (path: string, rowKey: string, mode: 'push' | 'replace' = 'push') => {
    if (!client || !current || busy) {
      return
    }
    const at = ++navigation.current
    setFailure(null)
    setOpening(rowKey)
    try {
      const next = await readHostDirectory(client, path, { markGitRepos })
      if (at === navigation.current) {
        setStack(mode === 'push' ? [...stack, next] : [next])
      }
    } catch (error) {
      if (at === navigation.current) {
        setFailure({ error, folder: path, mode })
      }
    } finally {
      if (at === navigation.current) {
        setOpening(null)
      }
    }
  }
  const retry = () => {
    if (failure?.folder) {
      void open(failure.folder, failure.mode === 'replace' ? '..' : failure.folder, failure.mode)
    } else {
      setAttempt((previous) => previous + 1)
    }
  }
  const entries = current ? shownEntries(current) : []
  // Only folders can be picked; a folder full of files would cost a row each.
  const folders = entries.filter((entry) => entry.isDirectory)
  const parent = current ? hostParentPath(current) : null
  // Up to a folder already under this one is Back; above the first folder, it replaces the stack.
  const up = () => {
    if (parent === null) {
      return
    }
    if (stack.at(-2)?.resolvedPath === parent) {
      cancelNavigation()
      setStack(stack.slice(0, -1))
    } else {
      void open(parent, '..', 'replace')
    }
  }
  const folder: HostFolder | null =
    current && !isHostDriveList(current)
      ? {
          path: current.resolvedPath,
          name: current.resolvedPath === home ? '~' : hostFolderName(current),
          baseName: hostFolderName(current),
          shown: hostHomeRelativePath(current.resolvedPath, home),
          count: entries.length,
          ...(current.isGitRepo !== undefined ? { isGitRepo: current.isGitRepo } : {})
        }
      : null

  return (
    <View style={styles.page}>
      <SheetHeader
        title={
          current
            ? (folder?.name ?? t('hostFolders.computer', 'Computer'))
            : t('hostFolders.chooseFolderTitle', 'Choose a folder')
        }
        subtitle={t('hostFolders.onHost', 'On {{host}}', { host: props.hostLabel })}
        onBack={{
          label: t('common.back', 'Back'),
          onPress: back,
          disabled: props.picking
        }}
      />
      {failure && !failure.folder ? (
        <MobileLoadErrorState error={failure.error} onRetry={retry} />
      ) : !current ? (
        <MobileStateView loading title={t('hostFolders.loadingFolders', 'Loading folders…')} />
      ) : (
        <>
          <SectionHeader
            first
            clipMiddle
            title={folder?.shown ?? t('hostFolders.computer', 'Computer')}
            trailing={
              parent !== null ? (
                <Pressable
                  onPress={up}
                  disabled={busy}
                  hitSlop={12}
                  accessibilityRole="button"
                  accessibilityLabel={t('hostFolders.enclosingFolder', 'Enclosing folder')}
                  style={({ pressed }) => pressed && styles.pressed}
                >
                  {opening === '..' ? (
                    <ActivityIndicator size="small" color={colors.textSecondary} />
                  ) : (
                    <ArrowUp size={16} color={colors.textSecondary} strokeWidth={2.2} />
                  )}
                </Pressable>
              ) : null
            }
          />
          {failure?.folder ? (
            <FolderNavigationError error={failure.error} onRetry={retry} busy={busy} />
          ) : null}
          {/* Fills the sheet so the button stays at its foot however few folders there are. */}
          <View style={styles.list}>
            {folders.length === 0 ? (
              <MobileStateView icon={FolderOpen} title={t('hostFolders.noFolders', 'No folders')} />
            ) : (
              <FlatList
                data={folders}
                keyExtractor={(entry) => entry.name}
                style={styles.group}
                keyboardShouldPersistTaps="handled"
                showsVerticalScrollIndicator={false}
                ItemSeparatorComponent={RowSeparator}
                renderItem={({ item: entry }) => {
                  const path = hostChildPath(current, entry.name)
                  const Icon = entry.isGitRepo ? FolderGit2 : Folder
                  return (
                    <ListRow
                      leading={<Icon size={18} color={colors.textSecondary} />}
                      title={entry.name}
                      navigates={opening !== path}
                      accessory={
                        opening === path ? (
                          <ActivityIndicator size="small" color={colors.textSecondary} />
                        ) : undefined
                      }
                      busy={busy}
                      onPress={() => void open(path, path)}
                    />
                  )
                }}
              />
            )}
          </View>
          {props.pickError && props.pickError.path === folder?.path ? (
            <Text style={styles.error}>{props.pickError.message}</Text>
          ) : null}
          <View style={styles.foot}>
            <SheetPrimaryButton
              label={
                !folder
                  ? t('hostFolders.chooseADrive', 'Choose a drive')
                  : props.pickLabel
                    ? props.pickLabel(folder)
                    : t('hostFolders.selectFolder', 'Select folder')
              }
              disabled={folder === null || opening !== null}
              busy={props.picking}
              onPress={() => folder && props.onPick(folder)}
            />
          </View>
        </>
      )}
    </View>
  )
}

function FolderNavigationError({
  error,
  onRetry,
  busy
}: {
  error: unknown
  onRetry: () => void
  busy: boolean
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const { message, details } = describeLoadError(error, t)
  return (
    <View style={styles.navigationError}>
      <View style={styles.navigationErrorRow}>
        <Text accessibilityRole="alert" style={styles.navigationErrorMessage}>
          {message}
        </Text>
        <MobileStateButton
          inRow
          label={t('common.retry', 'Retry')}
          onPress={onRetry}
          disabled={busy}
        />
      </View>
      {details ? <MobileStateDetails details={details} /> : null}
    </View>
  )
}

function RowSeparator() {
  const styles = useThemedStyles(stylesSheet)
  return <View style={styles.separator} />
}

const stylesSheet = themedStyleSheet((colors) => ({
  // The sheet's own surface: a fill pager page otherwise paints the screen colour inside the sheet.
  page: { flex: 1, backgroundColor: colors.sheetSurface },
  list: { flex: 1 },
  group: {
    flexGrow: 0,
    flexShrink: 1,
    backgroundColor: colors.sheetGroup,
    borderRadius: radii.surface,
    overflow: 'hidden'
  },
  separator: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.borderSubtle,
    marginLeft: LIST_LEADING_INSET
  },
  pressed: { opacity: feedback.pressedOpacity },
  navigationError: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm
  },
  navigationErrorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm
  },
  navigationErrorMessage: {
    flex: 1,
    fontSize: 13,
    color: colors.statusRed
  },
  error: {
    fontSize: 13,
    color: colors.statusRed,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md
  },
  foot: { paddingTop: spacing.md }
}))
