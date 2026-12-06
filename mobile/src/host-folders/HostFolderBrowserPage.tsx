// A folder picker on a paired computer, pushed inside a sheet: bot import's "Choose a folder", Add project's Open folder.
import { useEffect, useRef, useState } from 'react'
import { FlatList } from 'react-native'
import { ArrowUp, Folder, FolderGit2, FolderOpen } from 'lucide-react-native'
import { MobileLoadErrorState, MobileStateView } from '../components/feedback/MobileStateView'
import { SectionHeader } from '../components/list/ListGroup'
import { SheetHeader } from '../components/nav-bar/SheetHeader'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { Button } from '../ui/components/Button'
import { EmptyState } from '../ui/components/EmptyState'
import { ListRow, ListRowSeparatorContext } from '../ui/components/ListRow'
import { Spinner } from '../ui/components/Progress'
import { Text } from '../ui/components/Text'
import { Icon } from '../ui/icon'
import { MotionSurface, Pressable, View } from '../ui/primitives'
import { PRESS_OPACITY } from '../ui/motion'
import { useUiColors } from '../ui/theme/use-ui-colors'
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
  /** Why the last pick failed, shown above the button. */
  pickError?: string | null
}) {
  const colors = useUiColors()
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
  const back = () => {
    navigation.current += 1
    setOpening(null)
    setFailure(null)
    if (stack.length > 1) {
      setStack(stack.slice(0, -1))
    } else {
      props.onBack()
    }
  }
  // Android Back walks folder history as the header does; at the first folder the owner's Back takes over.
  useBackClaim(
    stack.length > 1
      ? () => {
          back()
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
    // The sheet's own surface: a fill pager page otherwise paints the screen colour inside the sheet.
    <View className="flex-1 bg-popover">
      <SheetHeader
        title={
          current
            ? (folder?.name ?? t('hostFolders.computer', 'Computer'))
            : t('hostFolders.chooseFolderTitle', 'Choose a folder')
        }
        subtitle={t('hostFolders.onHost', 'On {{host}}', { host: props.hostLabel })}
        onBack={{ label: t('common.back', 'Back'), onPress: back }}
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
                >
                  {({ pressed }) => (
                    <MotionSurface style={{ opacity: pressed ? PRESS_OPACITY : 1 }}>
                      {opening === '..' ? (
                        <Spinner />
                      ) : (
                        <Icon icon={ArrowUp} size={16} color={colors.mutedForeground} />
                      )}
                    </MotionSurface>
                  )}
                </Pressable>
              ) : null
            }
          />
          {/* Fills the sheet so the button stays at its foot however few folders there are. */}
          <View className="flex-1">
            {folders.length === 0 ? (
              <EmptyState icon={FolderOpen} title={t('hostFolders.noFolders', 'No folders')} />
            ) : (
              // The drawer already holds the 16 margin, so the card sits on it without ListSection's own.
              <View className="shrink grow-0 overflow-hidden rounded-lg bg-card">
                <FlatList
                  data={folders}
                  keyExtractor={(entry) => entry.name}
                  keyboardShouldPersistTaps="handled"
                  showsVerticalScrollIndicator={false}
                  renderItem={({ item: entry, index }) => {
                    const path = hostChildPath(current, entry.name)
                    return (
                      <ListRowSeparatorContext value={index < folders.length - 1}>
                        <ListRow
                          leading={{ kind: 'tile', icon: entry.isGitRepo ? FolderGit2 : Folder }}
                          title={entry.name}
                          navigates={opening !== path}
                          trailing={opening === path ? <Spinner /> : undefined}
                          // open() ignores taps while another folder opens or the pick runs.
                          onPress={() => void open(path, path)}
                        />
                      </ListRowSeparatorContext>
                    )
                  }}
                />
              </View>
            )}
          </View>
          {props.pickError ? (
            <Text variant="footnote" tone="danger" className="px-4 pt-3">
              {props.pickError}
            </Text>
          ) : null}
          <View className="pt-3">
            <Button
              size="lg"
              label={
                !folder
                  ? t('hostFolders.chooseADrive', 'Choose a drive')
                  : props.pickLabel
                    ? props.pickLabel(folder)
                    : t('hostFolders.selectFolder', 'Select folder')
              }
              disabled={folder === null || opening !== null}
              loading={props.picking}
              onPress={() => folder && props.onPick(folder)}
            />
          </View>
        </>
      )}
    </View>
  )
}
