import {
  Bot,
  Brain,
  Briefcase,
  ChartColumn,
  Check,
  CodeXml,
  Flame,
  Globe,
  Layers,
  type LucideIcon,
  Megaphone,
  Rocket,
  Shield,
  Sparkles,
  Star,
  Terminal,
  Trash2,
  TrendingUp,
  Wallet
} from 'lucide-react-native'
import { createElement, useMemo } from 'react'
import { Pressable, ScrollView, Text, TextInput, View } from 'react-native'
import { TextField } from '../../components/composer-input/TextField'
import { ListGroup, SectionHeader } from '../../components/list/ListGroup'
import { ListRow } from '../../components/list/ListRow'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { SheetPrimaryButton } from '../../components/sheets/SheetPrimaryButton'
import { SheetSecondaryButton } from '../../components/sheets/SheetSecondaryButton'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../theme/themed-styles'
import { localFolderSheetStyles } from './mobile-local-folder-sheet-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { HomeBotRow } from './home-bot-row-views'
import {
  LOCAL_FOLDER_PRESET_COLORS,
  LOCAL_FOLDER_PRESET_ICONS,
  extractMemberId,
  findFolderOwningMember,
  rowMemberId,
  type HomeLocalFoldersConfig,
  type LocalBotFolder,
  type ParsedBotFoldersImport
} from './home-local-folders'

const IMPORT_JSON_PLACEHOLDER =
  '{"folders":[{"id":"...","name":"Research","icon":"Rocket","color":"#8b5cf6","folded":false,"keys":["runtime:<envId>/<botId>"]}]}'

const PRESET_ICON_COMPONENTS: Record<string, LucideIcon> = {
  Layers,
  Rocket,
  Flame,
  Star,
  Briefcase,
  TrendingUp,
  Brain,
  Code: CodeXml,
  Terminal,
  Bot,
  Megaphone,
  Chart: ChartColumn,
  Wallet,
  Shield,
  Sparkles,
  Globe
}

export function resolveFolderIconComponent(name?: string): LucideIcon {
  if (name && Object.hasOwn(PRESET_ICON_COMPONENTS, name)) {
    return PRESET_ICON_COMPONENTS[name]
  }
  return Layers
}

export function MobileLocalFolderEditView({
  editingFolder,
  localConfig,
  listedRows,
  draftName,
  draftIcon,
  draftColor,
  draftKeys,
  onChangeName,
  onChangeIcon,
  onChangeColor,
  onToggleMember,
  onBack,
  onSave,
  onDelete
}: {
  editingFolder: LocalBotFolder | null
  localConfig: HomeLocalFoldersConfig
  listedRows: readonly HomeBotRow[]
  draftName: string
  draftIcon: string
  draftColor: string
  draftKeys: readonly string[]
  onChangeName: (value: string) => void
  onChangeIcon: (value: string) => void
  onChangeColor: (value: string) => void
  onToggleMember: (row: HomeBotRow) => void
  onBack: () => void
  onSave: () => void
  onDelete: (folder: LocalBotFolder) => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(localFolderSheetStyles)
  const draftMemberIds = useMemo(
    () => new Set(draftKeys.map((key) => extractMemberId(key) ?? key)),
    [draftKeys]
  )

  return (
    <>
      <SheetHeader
        title={
          editingFolder
            ? t('home.localFolders.editTitle', 'Edit folder')
            : t('home.localFolders.newTitle', 'New folder')
        }
        leading={{ label: t('common.back', 'Back'), onPress: onBack }}
        trailing={{ label: t('common.save', 'Save'), onPress: onSave }}
      />
      <ScrollView
        style={styles.fill}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
        <ListGroup>
          <TextField
            label={t('home.localFolders.nameLabel', 'Name')}
            value={draftName}
            onChangeText={onChangeName}
            placeholder={t('home.localFolders.namePlaceholder', 'e.g. Research')}
            autoCapitalize="none"
            autoCorrect={false}
          />
        </ListGroup>

        <View>
          <SectionHeader title={t('home.localFolders.iconLabel', 'Icon')} first />
          <View style={styles.card}>
            <View style={styles.iconGrid}>
              {LOCAL_FOLDER_PRESET_ICONS.map((name) => {
                const active = draftIcon === name
                return (
                  <Pressable
                    key={name}
                    accessibilityRole="button"
                    accessibilityLabel={t('home.localFolders.iconOption', 'Icon {{name}}', {
                      name
                    })}
                    onPress={() => onChangeIcon(name)}
                    style={[
                      styles.iconOption,
                      active && {
                        backgroundColor: `${draftColor}26`,
                        borderColor: draftColor
                      }
                    ]}
                  >
                    {createElement(resolveFolderIconComponent(name), {
                      size: 19,
                      color: active ? draftColor : colors.textSecondary
                    })}
                  </Pressable>
                )
              })}
            </View>
          </View>
        </View>

        <View>
          <SectionHeader title={t('home.localFolders.colorLabel', 'Color')} first />
          <View style={styles.card}>
            <View style={styles.colorRow}>
              {LOCAL_FOLDER_PRESET_COLORS.map((hex) => {
                const active = draftColor.toLowerCase() === hex.toLowerCase()
                return (
                  <Pressable
                    key={hex}
                    accessibilityRole="button"
                    accessibilityLabel={t('home.localFolders.colorOption', 'Color {{color}}', {
                      color: hex
                    })}
                    onPress={() => onChangeColor(hex)}
                    style={[
                      styles.colorSwatch,
                      { backgroundColor: hex },
                      active && styles.colorSwatchActive
                    ]}
                  >
                    {active ? <Check size={16} color="#FFFFFF" strokeWidth={2.6} /> : null}
                  </Pressable>
                )
              })}
            </View>
          </View>
        </View>

        <View>
          <SectionHeader
            title={t(
              'home.localFolders.selectMembers',
              'Bots and groups in this folder ({{count}} selected)',
              { count: draftKeys.length }
            )}
            first
          />
          {listedRows.length === 0 ? (
            <ListGroup>
              <View style={styles.emptyCard}>
                <Text style={styles.emptyBody}>
                  {t(
                    'home.localFolders.noBotsLoaded',
                    'No bots loaded yet. Save this folder now and assign members once a computer connects, or import JSON.'
                  )}
                </Text>
              </View>
            </ListGroup>
          ) : (
            <ListGroup>
              {listedRows.map((row) => {
                const memberId = rowMemberId(row)
                const checked = draftMemberIds.has(memberId)
                const otherFolder = findFolderOwningMember(localConfig, memberId, editingFolder?.id)
                const subtitleParts: string[] = []
                if (row.kind === 'group') {
                  subtitleParts.push(t('home.localFolders.groupKind', 'Group'))
                }
                if (otherFolder && !checked) {
                  subtitleParts.push(
                    t('home.localFolders.moveFromFolder', 'In "{{name}}" · tap to move', {
                      name: otherFolder.name
                    })
                  )
                }
                return (
                  <ListRow
                    key={row.key}
                    title={row.title}
                    subtitle={subtitleParts.length > 0 ? subtitleParts.join(' · ') : undefined}
                    checked={checked}
                    accessory={
                      <View
                        style={[
                          styles.checkbox,
                          checked && {
                            backgroundColor: draftColor,
                            borderColor: draftColor
                          }
                        ]}
                      >
                        {checked ? <Check size={14} color="#FFFFFF" strokeWidth={2.6} /> : null}
                      </View>
                    }
                    onPress={() => onToggleMember(row)}
                  />
                )
              })}
            </ListGroup>
          )}
        </View>

        {editingFolder ? (
          <ListGroup>
            <ListRow
              title={t('home.localFolders.deleteThisFolder', 'Delete folder')}
              leading={<Trash2 size={20} color={colors.statusRed} />}
              destructive
              onPress={() => onDelete(editingFolder)}
            />
          </ListGroup>
        ) : null}
      </ScrollView>
    </>
  )
}

export function MobileLocalFolderImportView({
  importJson,
  parsedImport,
  onChangeJson,
  onPaste,
  onBack,
  onConfirm
}: {
  importJson: string
  parsedImport: ParsedBotFoldersImport | null
  onChangeJson: (value: string) => void
  onPaste: () => void
  onBack: () => void
  onConfirm: () => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(localFolderSheetStyles)

  const importErrorMessage =
    parsedImport && !parsedImport.ok
      ? parsedImport.errorCode === 'empty'
        ? t('home.localFolders.importErrorEmpty', 'Paste exported folder JSON first.')
        : parsedImport.errorCode === 'invalid_json'
          ? t(
              'home.localFolders.importErrorInvalidJson',
              'Invalid JSON. Make sure you copied the full orca.botSidebarFolders.v1 payload.'
            )
          : parsedImport.errorCode === 'missing_folders'
            ? t(
                'home.localFolders.importErrorMissingFolders',
                'No valid folders array found. Expected {"folders":[{"id":"...","name":"...","keys":[...]}]}.'
              )
            : t('home.localFolders.importErrorNoValid', 'No valid folders found in this JSON.')
      : null

  return (
    <>
      <SheetHeader
        title={t('home.localFolders.importTitle', 'Import folder JSON')}
        leading={{ label: t('common.back', 'Back'), onPress: onBack }}
      />
      <ScrollView
        style={styles.fill}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
        <Text style={styles.helperText}>
          {t(
            'home.localFolders.importInstructions',
            'Paste the value of orca.botSidebarFolders.v1 from desktop below. Member IDs are matched automatically against the connected host.'
          )}
        </Text>

        <SheetSecondaryButton
          label={t('home.localFolders.pasteFromClipboard', 'Paste from clipboard')}
          onPress={onPaste}
        />

        <TextInput
          multiline
          value={importJson}
          onChangeText={onChangeJson}
          placeholder={IMPORT_JSON_PLACEHOLDER}
          placeholderTextColor={colors.textMuted}
          autoCapitalize="none"
          autoCorrect={false}
          textAlignVertical="top"
          accessibilityLabel={t('home.localFolders.importInputLabel', 'Folder JSON input')}
          testID="import-folders-json-input"
          style={styles.jsonInput}
        />

        {importJson.trim().length > 0 && parsedImport ? (
          parsedImport.ok ? (
            <View style={styles.previewCard}>
              <Text style={styles.previewTitle}>
                {t(
                  'home.localFolders.importPreviewSummary',
                  'Parsed {{folders}} folders · matched {{matched}} / {{total}} members',
                  {
                    folders: parsedImport.stats.totalFolders,
                    matched: parsedImport.stats.matchedCount,
                    total: parsedImport.stats.totalKeys
                  }
                )}
              </Text>
              {parsedImport.stats.folderMatches.map((item) => (
                <Text key={item.id} style={styles.previewRow}>
                  {t(
                    'home.localFolders.importPreviewFolder',
                    '• {{name}} · matched {{matched}} / {{total}}',
                    {
                      name: item.name,
                      matched: item.matchedCount,
                      total: item.totalKeys
                    }
                  )}
                </Text>
              ))}
            </View>
          ) : (
            <View style={[styles.previewCard, styles.previewErrorCard]}>
              <Text style={styles.previewErrorText}>{importErrorMessage}</Text>
            </View>
          )
        ) : null}

        <SheetPrimaryButton
          label={t('home.localFolders.confirmImport', 'Import folders')}
          disabled={!parsedImport || !parsedImport.ok}
          onPress={onConfirm}
          testID="confirm-import-folders-button"
        />
      </ScrollView>
    </>
  )
}
