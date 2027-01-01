// A folder picker on a paired computer, pushed inside a sheet: bot import's "Choose a folder", Add project's Open folder.
import { useEffect, useRef, useState } from 'react'
import {
  ActivityIndicator,
  FlatList,
  Keyboard,
  Pressable,
  StyleSheet,
  Text,
  View
} from 'react-native'
import { ArrowUp, Folder, FolderGit2, FolderOpen } from 'lucide-react-native'
import { MobileSearchField } from '../components/controls/MobileSearchField'
import {
  MobileLoadErrorState,
  MobileNoMatchState,
  MobileStateView
} from '../components/feedback/MobileStateView'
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
import { WaitSpinner } from '../components/feedback/WaitSpinner'
import { searchHostFolders } from './host-folder-search'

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
  // Narrows the folder showing; opening another starts it over.
  const [query, setQuery] = useState('')
  // Back past a folder still opening drops its answer.
  const navigation = useRef(0)
  useEffect(() => {
    if (!client) {
      return
    }
    let live = true
    setFailure(null)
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
    }
  }, [client, attempt, markGitRepos, openChild, startPath])

  const current = stack.at(-1)
  const busy = opening !== null || props.picking === true
  const failedToOpen = failure?.folder !== undefined
  const back = () => {
    navigation.current += 1
    setOpening(null)
    setFailure(null)
    // A folder that failed to open was never added to the stack.
    if (failedToOpen) {
      return
    }
    if (stack.length > 1) {
      setQuery('')
      setStack(stack.slice(0, -1))
    } else {
      props.onBack()
    }
  }
  // Android Back walks folder history as the header does; at the first folder the owner's Back takes over.
  useBackClaim(
    failedToOpen || stack.length > 1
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
    Keyboard.dismiss()
    setOpening(rowKey)
    try {
      const next = await readHostDirectory(client, path, { markGitRepos })
      if (at === navigation.current) {
        setQuery('')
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
  const entries = current ? shownEntries(current) : []
  // Only folders can be picked; a folder full of files would cost a row each.
  const folders = entries.filter((entry) => entry.isDirectory)
  const matches = searchHostFolders(folders, query)
  const parent = current ? hostParentPath(current) : null
  // Up to a folder already under this one is Back; above the first folder, it replaces the stack.
  const up = () => {
    if (parent === null) {
      return
    }
    if (stack.at(-2)?.resolvedPath === parent) {
      back()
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
      {failure ? (
        <MobileLoadErrorState
          error={failure.error}
          onRetry={() => {
            setFailure(null)
            if (failure.folder) {
              void open(failure.folder, failure.folder, failure.mode)
            } else if (!current) {
              setAttempt(attempt + 1)
            }
          }}
        />
      ) : !current ? (
        <MobileStateView loading title={t('hostFolders.loadingFolders', 'Loading folders…')} />
      ) : (
        <>
          {folders.length > 0 ? (
            <MobileSearchField
              value={query}
              onChangeText={setQuery}
              placeholder={t('hostFolders.searchFolders', 'Search folders')}
            />
          ) : null}
          <SectionHeader
            first={folders.length === 0}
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
          {/* Fills the sheet so the button stays at its foot however few folders there are. */}
          <View style={styles.list}>
            {folders.length === 0 ? (
              <MobileStateView icon={FolderOpen} title={t('hostFolders.noFolders', 'No folders')} />
            ) : matches.length === 0 ? (
              <MobileNoMatchState
                message={t('hostFolders.noMatch', 'No folders match “{{query}}”', {
                  query: query.trim()
                })}
                onClear={() => setQuery('')}
              />
            ) : (
              <FlatList
                data={matches}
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
                      accessory={opening === path ? <WaitSpinner /> : undefined}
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
    borderRadius: radii.group,
    overflow: 'hidden'
  },
  separator: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.separator,
    marginLeft: LIST_LEADING_INSET,
    marginRight: spacing.lg
  },
  pressed: { opacity: feedback.pressedOpacity },
  error: {
    fontSize: 13,
    color: colors.statusRed,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md
  },
  foot: { paddingTop: spacing.md }
}))
