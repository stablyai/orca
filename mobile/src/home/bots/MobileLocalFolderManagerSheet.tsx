import { ArrowDown, ArrowUp, Download, FolderPlus, Trash2, Upload } from 'lucide-react-native'
import { createElement, useCallback, useMemo, useState } from 'react'
import { Alert, Pressable, ScrollView, Text, View } from 'react-native'
import { BottomDrawer } from '../../components/bottom-drawer/BottomDrawer'
import { LIST_LEADING_INSET, ListGroup, SectionHeader } from '../../components/list/ListGroup'
import { ListRow } from '../../components/list/ListRow'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useClipboardReader, useClipboardWriter } from '../../platform/clipboard/clipboard'
import { useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { HomeBotRow } from './home-bot-row-views'
import {
  MAX_LOCAL_FOLDER_KEYS_TOTAL,
  MAX_LOCAL_FOLDERS,
  clearHomeLocalFolders,
  countFolderMatches,
  editHomeLocalFolders,
  extractMemberId,
  rowMemberId,
  setHomeLocalFolders,
  useHomeLocalFolders,
  type HomeLocalFoldersConfig,
  type LocalBotFolder
} from './home-local-folders'
import {
  createLocalFolder,
  deleteLocalFolder,
  exportLocalFoldersJson,
  moveLocalFolder,
  parseBotFoldersJson,
  updateLocalFolder
} from './home-local-folders-ops'
import { localFolderSheetStyles } from './mobile-local-folder-sheet-styles'
import {
  MobileLocalFolderEditView,
  MobileLocalFolderImportView,
  resolveFolderIconComponent
} from './MobileLocalFolderEditorViews'

type Mode = 'list' | 'edit' | 'import'

/**
 * Pure local bot folder manager sheet: creates, edits, reorders, deletes, and imports/exports
 * folder JSON locally as a fallback when a host has not mirrored sidebar folders.
 */
export function MobileLocalFolderManagerSheet({
  visible,
  listedRows,
  onClose
}: {
  visible: boolean
  listedRows: readonly HomeBotRow[]
  onClose: () => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(localFolderSheetStyles)
  const localConfig = useHomeLocalFolders()
  const clipboardWriter = useClipboardWriter()
  const clipboardReader = useClipboardReader()

  const [mode, setMode] = useState<Mode>('list')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [draftName, setDraftName] = useState('')
  const [draftIcon, setDraftIcon] = useState<string>('Layers')
  const [draftColor, setDraftColor] = useState<string>('#8b5cf6')
  const [draftKeys, setDraftKeys] = useState<string[]>([])
  const [importJson, setImportJson] = useState('')

  // Local folders match folderSource.rows, which excludes shared agents.
  const folderableRows = useMemo(
    () => listedRows.filter((row) => row.kind !== 'shared'),
    [listedRows]
  )

  const alertSaveFailed = useCallback(() => {
    Alert.alert(
      t('home.localFolders.saveFailedTitle', 'Save failed'),
      t(
        'home.localFolders.saveFailedBody',
        'Could not save local folders. Previous state restored.'
      )
    )
  }, [t])

  const saveFolders = useCallback(
    (next: HomeLocalFoldersConfig) => {
      setHomeLocalFolders(next, alertSaveFailed)
    },
    [alertSaveFailed]
  )

  const editFolders = useCallback(
    (edit: (prev: HomeLocalFoldersConfig) => HomeLocalFoldersConfig | null) => {
      void editHomeLocalFolders(edit, alertSaveFailed)
    },
    [alertSaveFailed]
  )

  const resetToList = useCallback(() => {
    setMode('list')
    setEditingId(null)
    setDraftName('')
    setDraftKeys([])
    setImportJson('')
  }, [])

  const openCreate = useCallback(() => {
    setEditingId(null)
    setDraftName('')
    setDraftIcon('Layers')
    setDraftColor('#8b5cf6')
    setDraftKeys([])
    setMode('edit')
  }, [])

  const openEdit = useCallback((folder: LocalBotFolder) => {
    setEditingId(folder.id)
    setDraftName(folder.name)
    setDraftIcon(folder.icon ?? 'Layers')
    setDraftColor(folder.color ?? '#8b5cf6')
    setDraftKeys([...folder.keys])
    setMode('edit')
  }, [])

  const handleSaveEdit = useCallback(() => {
    const trimmed = draftName.trim()
    if (!trimmed) {
      Alert.alert(
        t('home.localFolders.nameRequiredTitle', 'Folder name required'),
        t('home.localFolders.nameRequiredBody', 'Enter a name for this folder.')
      )
      return
    }
    const input = {
      name: trimmed,
      icon: draftIcon,
      color: draftColor,
      keys: draftKeys
    }
    const preview = editingId
      ? updateLocalFolder(localConfig, editingId, input)
      : createLocalFolder(localConfig, input)
    if (!preview.ok) {
      if (preview.errorCode === 'too_many_folders') {
        Alert.alert(
          t('home.localFolders.limitReachedTitle', 'Folder limit reached'),
          t('home.localFolders.tooManyFoldersBody', 'You can create up to {{max}} local folders.', {
            max: MAX_LOCAL_FOLDERS
          })
        )
      } else if (preview.errorCode === 'too_many_keys') {
        Alert.alert(
          t('home.localFolders.limitReachedTitle', 'Folder limit reached'),
          t(
            'home.localFolders.tooManyKeysBody',
            'Local folders can hold up to {{max}} members in total.',
            { max: MAX_LOCAL_FOLDER_KEYS_TOTAL }
          )
        )
      }
      return
    }
    editFolders((prev) => {
      const result = editingId
        ? updateLocalFolder(prev, editingId, input)
        : createLocalFolder(prev, input)
      return result.ok ? result.config : null
    })
    setMode('list')
  }, [draftColor, draftIcon, draftKeys, draftName, editFolders, editingId, localConfig, t])

  const handleDeleteFolder = useCallback(
    (folder: LocalBotFolder) => {
      Alert.alert(
        t('home.localFolders.deleteTitle', 'Delete folder'),
        t(
          'home.localFolders.deleteBody',
          'Remove local folder "{{name}}"? Bots inside it will not be deleted.',
          { name: folder.name }
        ),
        [
          { text: t('common.cancel', 'Cancel'), style: 'cancel' },
          {
            text: t('common.delete', 'Delete'),
            style: 'destructive',
            onPress: () => {
              editFolders((prev) => deleteLocalFolder(prev, folder.id))
              if (editingId === folder.id) {
                setMode('list')
                setEditingId(null)
              }
            }
          }
        ]
      )
    },
    [editFolders, editingId, t]
  )

  const handleClearAll = useCallback(() => {
    Alert.alert(
      t('home.localFolders.clearTitle', 'Clear local folders'),
      t(
        'home.localFolders.clearBody',
        'Clearing local folders falls back to host-mirrored botSidebarFolders. Continue?'
      ),
      [
        { text: t('common.cancel', 'Cancel'), style: 'cancel' },
        {
          text: t('home.localFolders.clear', 'Clear'),
          style: 'destructive',
          onPress: () => {
            clearHomeLocalFolders(() => {
              Alert.alert(
                t('home.localFolders.clearFailedTitle', 'Action failed'),
                t('home.localFolders.clearFailedBody', 'Could not clear local folders. Try again.')
              )
            })
          }
        }
      ]
    )
  }, [t])

  const handleExport = useCallback(async () => {
    if (localConfig.folders.length === 0) {
      return
    }
    try {
      await clipboardWriter.writeText(exportLocalFoldersJson(localConfig))
      Alert.alert(
        t('home.localFolders.copiedTitle', 'Copied'),
        t('home.localFolders.copiedBody', 'Copied {{count}} folders JSON to clipboard.', {
          count: localConfig.folders.length
        })
      )
    } catch {
      Alert.alert(
        t('home.localFolders.copyFailedTitle', 'Copy failed'),
        t('home.localFolders.copyFailedBody', 'Could not access the clipboard.')
      )
    }
  }, [clipboardWriter, localConfig, t])

  const handlePasteFromClipboard = useCallback(async () => {
    try {
      const text = await clipboardReader.readText()
      if (!text.trim()) {
        Alert.alert(
          t('home.localFolders.clipboardEmptyTitle', 'Clipboard is empty'),
          t(
            'home.localFolders.clipboardEmptyBody',
            'Copy orca.botSidebarFolders.v1 JSON on desktop first.'
          )
        )
        return
      }
      setImportJson(text)
    } catch {
      Alert.alert(
        t('home.localFolders.readClipboardFailedTitle', 'Read failed'),
        t(
          'home.localFolders.readClipboardFailedBody',
          'Could not read the clipboard. Paste directly into the field below.'
        )
      )
    }
  }, [clipboardReader, t])

  const parsedImport = useMemo(
    () => (mode === 'import' ? parseBotFoldersJson(importJson, folderableRows) : null),
    [folderableRows, importJson, mode]
  )

  const handleConfirmImport = useCallback(() => {
    if (!parsedImport || !parsedImport.ok) {
      return
    }
    saveFolders(parsedImport.config)
    const { totalFolders, matchedCount, totalKeys } = parsedImport.stats
    setImportJson('')
    setMode('list')
    Alert.alert(
      t('home.localFolders.importSuccessTitle', 'Imported'),
      t(
        'home.localFolders.importSuccessBody',
        'Imported {{folders}} folders; matched {{matched}} / {{total}} members on this host.',
        { folders: totalFolders, matched: matchedCount, total: totalKeys }
      )
    )
  }, [parsedImport, saveFolders, t])

  const toggleMember = useCallback((row: HomeBotRow) => {
    const memberId = rowMemberId(row)
    setDraftKeys((prev) => {
      const exists = prev.some((key) => (extractMemberId(key) ?? key) === memberId)
      if (exists) {
        return prev.filter((key) => (extractMemberId(key) ?? key) !== memberId)
      }
      return [...prev, memberId]
    })
  }, [])

  const editingFolder = useMemo(
    () => (editingId ? (localConfig.folders.find((f) => f.id === editingId) ?? null) : null),
    [editingId, localConfig.folders]
  )

  return (
    <BottomDrawer
      visible={visible}
      onClose={onClose}
      onAfterClose={resetToList}
      fillAvailable
      contentScrollable={false}
      dragContentToDismiss={false}
    >
      <View style={styles.fill}>
        {mode === 'list' ? (
          <>
            <SheetHeader
              title={t('home.localFolders.manageTitle', 'Manage folders')}
              trailing={{ label: t('common.done', 'Done'), onPress: onClose }}
            />
            <ScrollView
              style={styles.fill}
              contentContainerStyle={styles.content}
              keyboardShouldPersistTaps="handled"
            >
              <View>
                <SectionHeader title={t('home.localFolders.actionsSection', 'Actions')} first />
                <ListGroup separatorInset={LIST_LEADING_INSET}>
                  <ListRow
                    title={t('home.localFolders.newTitle', 'New folder')}
                    leading={<FolderPlus size={20} color={colors.accentBlue} />}
                    accent
                    onPress={openCreate}
                  />
                  <ListRow
                    title={t('home.localFolders.importAction', 'Import folder JSON')}
                    subtitle={t(
                      'home.localFolders.importActionSubtitle',
                      'Paste desktop orca.botSidebarFolders.v1 configuration'
                    )}
                    leading={<Upload size={20} color={colors.textPrimary} />}
                    navigates
                    onPress={() => setMode('import')}
                  />
                  <ListRow
                    title={t('home.localFolders.exportAction', 'Export local folders JSON')}
                    subtitle={
                      localConfig.folders.length > 0
                        ? t(
                            'home.localFolders.exportActionCount',
                            'Copy {{count}} local folders to clipboard',
                            { count: localConfig.folders.length }
                          )
                        : t('home.localFolders.exportActionEmpty', 'No local folders to export')
                    }
                    leading={
                      <Download
                        size={20}
                        color={
                          localConfig.folders.length > 0 ? colors.textPrimary : colors.textMuted
                        }
                      />
                    }
                    disabled={localConfig.folders.length === 0}
                    onPress={() => void handleExport()}
                  />
                  {localConfig.folders.length > 0 ? (
                    <ListRow
                      title={t(
                        'home.localFolders.clearAction',
                        'Clear local folders (use host folders)'
                      )}
                      leading={<Trash2 size={20} color={colors.statusRed} />}
                      destructive
                      onPress={handleClearAll}
                    />
                  ) : null}
                </ListGroup>
              </View>

              <View>
                <SectionHeader
                  title={t('home.localFolders.listSection', 'Local folders ({{count}})', {
                    count: localConfig.folders.length
                  })}
                />
                {localConfig.folders.length === 0 ? (
                  <ListGroup>
                    <View style={styles.emptyCard}>
                      <Text style={styles.emptyTitle}>
                        {t('home.localFolders.emptyTitle', 'No local folders configured')}
                      </Text>
                      <Text style={styles.emptyBody}>
                        {t(
                          'home.localFolders.emptyBody',
                          'Local folders override host-mirrored order as a fallback when a host has not synced sidebar folders. Clear them to revert to host order.'
                        )}
                      </Text>
                    </View>
                  </ListGroup>
                ) : (
                  <ListGroup separatorInset={LIST_LEADING_INSET}>
                    {localConfig.folders.map((folder, index) => {
                      const matchStats = countFolderMatches(folder, folderableRows)
                      const isFirst = index === 0
                      const isLast = index === localConfig.folders.length - 1
                      const tint = folder.color ?? colors.textMuted
                      return (
                        <ListRow
                          key={folder.id}
                          title={folder.name}
                          subtitle={t(
                            'home.localFolders.folderMatchCount',
                            'Matched {{matched}} / {{total}}',
                            { matched: matchStats.matched, total: matchStats.total }
                          )}
                          leading={
                            <View style={[styles.iconChip, { backgroundColor: `${tint}26` }]}>
                              {createElement(resolveFolderIconComponent(folder.icon), {
                                size: 16,
                                color: tint
                              })}
                            </View>
                          }
                          accessory={
                            <View style={styles.rowActions}>
                              <Pressable
                                hitSlop={6}
                                disabled={isFirst}
                                accessibilityRole="button"
                                accessibilityLabel={t(
                                  'home.localFolders.moveUp',
                                  'Move {{name}} up',
                                  { name: folder.name }
                                )}
                                onPress={() =>
                                  editFolders((prev) => moveLocalFolder(prev, folder.id, 'up'))
                                }
                                style={[styles.iconActionBtn, isFirst && styles.disabledBtn]}
                              >
                                <ArrowUp size={16} color={colors.textSecondary} />
                              </Pressable>
                              <Pressable
                                hitSlop={6}
                                disabled={isLast}
                                accessibilityRole="button"
                                accessibilityLabel={t(
                                  'home.localFolders.moveDown',
                                  'Move {{name}} down',
                                  { name: folder.name }
                                )}
                                onPress={() =>
                                  editFolders((prev) => moveLocalFolder(prev, folder.id, 'down'))
                                }
                                style={[styles.iconActionBtn, isLast && styles.disabledBtn]}
                              >
                                <ArrowDown size={16} color={colors.textSecondary} />
                              </Pressable>
                              <Pressable
                                hitSlop={6}
                                accessibilityRole="button"
                                accessibilityLabel={t(
                                  'home.localFolders.deleteFolderLabel',
                                  'Delete {{name}}',
                                  { name: folder.name }
                                )}
                                onPress={() => handleDeleteFolder(folder)}
                                style={styles.iconActionBtn}
                              >
                                <Trash2 size={16} color={colors.statusRed} />
                              </Pressable>
                            </View>
                          }
                          onPress={() => openEdit(folder)}
                        />
                      )
                    })}
                  </ListGroup>
                )}
              </View>
            </ScrollView>
          </>
        ) : mode === 'edit' ? (
          <MobileLocalFolderEditView
            editingFolder={editingFolder}
            localConfig={localConfig}
            listedRows={folderableRows}
            draftName={draftName}
            draftIcon={draftIcon}
            draftColor={draftColor}
            draftKeys={draftKeys}
            onChangeName={setDraftName}
            onChangeIcon={setDraftIcon}
            onChangeColor={setDraftColor}
            onToggleMember={toggleMember}
            onBack={() => setMode('list')}
            onSave={handleSaveEdit}
            onDelete={handleDeleteFolder}
          />
        ) : (
          <MobileLocalFolderImportView
            importJson={importJson}
            parsedImport={parsedImport}
            onChangeJson={setImportJson}
            onPaste={() => void handlePasteFromClipboard()}
            onBack={() => setMode('list')}
            onConfirm={handleConfirmImport}
          />
        )}
      </View>
    </BottomDrawer>
  )
}
