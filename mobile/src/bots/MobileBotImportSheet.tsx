// Import from another app, from New bot: pick a bot OpenClaw, Hermes or OpenBot keeps on the bot's computer, or
// the folder an old bot exported there; the new bot's first turn brings it over. The desktop's ImportBotDialog.
import { useRef, useState, type ReactElement, type ReactNode } from 'react'
import type { HostInstance } from 'react-native'
import { Ellipsis, Plus } from 'lucide-react-native'
import { BottomDrawer, OptionPager, useOptionPager } from '../components/bottom-drawer/BottomDrawer'
import { useBottomDrawerModalHostBackClaim } from '../components/bottom-drawer/bottom-drawer-modal-host-scope'
import { MobileAgentIcon } from '../components/icons/MobileAgentIcon'
import { NavBarButton } from '../components/nav-bar/NavBarButton'
import { Menu } from '../ui/components/Menu'
import { SheetHeader } from '../components/nav-bar/SheetHeader'
import { Button } from '../ui/components/Button'
import { ListGroup, ListRow as OldListRow } from '../components/list/ListGroup'
import { ListSection } from '../ui/components/ListSection'
import { Text } from '../ui/components/Text'
import { TextArea, TextField } from '../ui/components/TextField'
import { Icon } from '../ui/icon'
import { ScrollView, View } from '../ui/primitives'
import { useUiColors } from '../ui/theme/use-ui-colors'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useBackClaim } from '../navigation/use-back-claim'
import { useClipboardWriter } from '../platform/clipboard/clipboard'
import { triggerError } from '../platform/haptics/haptics'
import { SettingsNote } from '../settings/settings-screen-frame'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { BOT_NAME_MAX_LENGTH } from '../../../src/shared/bot-types'
import {
  BOT_IMPORT_APP_LABELS,
  BOT_IMPORT_EXPORT_PROMPT,
  BOT_IMPORT_REPLY_MAX,
  botNameFromExportFolder
} from '../../../src/shared/bots/bot-import'
import { botImportPickDetail, pickKey } from './bot-import-picks'
import type { BotCreateParams } from '../../../src/shared/rpc-contract/bots-params'
import { getRuntimePathBasename } from '../../../src/shared/file-access/cross-platform-path'
import { sliceAtCodeUnitLimit } from '../../../src/shared/text/surrogate-safe-text-slice'
import type { BotImportSourcesRead } from './bot-import-host-reads'
import type { ListedBot } from './host-bots-operations'
import { MobileBotImportHero } from './MobileBotImportHero'
import { HostFolderBrowserPage, type HostFolder } from '../host-folders/HostFolderBrowserPage'
import { MobileBotImportExportSteps } from './MobileBotImportExportSteps'

export type BotImportFrom = NonNullable<BotCreateParams['importFrom']>

// Hairlines from the names: 16 + the 40 app tile + 12.
const PICK_INSET = 68

export function MobileBotImportSheet(props: {
  visible: boolean
  hostLabel: string
  /** The update notice for a computer too old to list other apps' bots. */
  updateNotice: ReactNode
  /** The route to the bot's computer, for its folders; null once it can't be reached. */
  client: RpcClient | null
  read: BotImportSourcesRead
  /** The new bot's picture, with its shuffle. */
  picture: ReactNode
  /** Runs on and Agent, as New bot's rows, and the note under them. */
  pickerRows: readonly ReactElement[]
  pickerNote: ReactNode
  /** The computer is reachable and has said which agents it has. */
  ready: boolean
  /** The computer's bots, for the one an earlier import made. */
  bots: readonly ListedBot[]
  /** Opens that bot's Home Chat with `draft`; null where this sheet can't open a bot. */
  onUpdate: ((bot: ListedBot, draft: string) => void) | null
  creating: boolean
  error: string | null
  onBack: () => void
  onClose: () => void
  onAfterClose?: () => void
  onCreate: (name: string, importFrom: BotImportFrom) => void
}) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const clipboard = useClipboardWriter()
  const pager = useOptionPager<'folder'>()
  const [view, setView] = useState<'pick' | 'export'>('pick')
  const [pickedKey, setPickedKey] = useState<string | null>(null)
  // Follows the picked bot, or the exported folder, until the owner types one.
  const [typedName, setTypedName] = useState<string | null>(null)
  const [folder, setFolder] = useState<HostFolder | null>(null)
  const [reply, setReply] = useState('')
  const [copied, setCopied] = useState(false)
  // Make a new bot instead: a pick imported before names another bot rather than updating it.
  const [copying, setCopying] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const menuAnchor = useRef<HostInstance>(null)
  useBottomDrawerModalHostBackClaim(pager.page ? pager.close : null)
  useBackClaim(
    pager.page
      ? () => {
          pager.close()
          return true
        }
      : null
  )

  const { read } = props
  const picks =
    read.status === 'ready'
      ? read.sources.flatMap((source) => source.bots.map((bot) => ({ source, bot })))
      : []
  // With nothing found there is nothing to pick: straight to asking the old bot.
  const nothingFound = read.status !== 'loading' && picks.length === 0
  const exporting = view === 'export' || nothingFound
  const pick = exporting
    ? null
    : (picks.find((entry) => pickKey(entry) === pickedKey) ?? picks[0] ?? null)
  const suggestion = folder
    ? sliceAtCodeUnitLimit(botNameFromExportFolder(folder.path) ?? '', BOT_NAME_MAX_LENGTH)
    : ''
  // A bot imported before starts unnamed, so a second import is a choice.
  const name =
    typedName ??
    (exporting
      ? suggestion
      : pick && !pick.bot.importedAs
        ? sliceAtCodeUnitLimit(pick.bot.name, BOT_NAME_MAX_LENGTH)
        : '')
  const trimmed = name.trim()
  const imported = pick?.bot.importedAs ?? null
  const madeBefore = imported ? (props.bots.find((bot) => bot.id === imported.botId) ?? null) : null
  // The bot an earlier import made gets the new things, instead of a second bot; one this sheet
  // can't open is imported again under a new name.
  const again = imported && madeBefore && props.onUpdate && !copying && !trimmed ? imported : null
  const existing = again ? madeBefore : null
  const update =
    existing && pick && props.onUpdate
      ? () =>
          props.onUpdate?.(
            existing,
            t('bots.import.updateDraft', 'Bring over anything new from {{name}} in {{app}}.', {
              name: pick.bot.name,
              app: BOT_IMPORT_APP_LABELS[pick.source.app]
            })
          )
      : null
  const importFrom: BotImportFrom | null = exporting
    ? folder && {
        app: 'export',
        path: folder.path,
        name: trimmed,
        ...(reply.trim() ? { reply } : {})
      }
    : pick && {
        app: pick.source.app,
        path: pick.bot.absolutePath,
        agent: pick.bot.agent,
        name: pick.bot.name
      }
  const canCreate =
    props.ready && read.status === 'ready' && trimmed.length > 0 && importFrom !== null

  const oldName = exporting
    ? folder && (botNameFromExportFolder(folder.path) ?? getRuntimePathBasename(folder.path))
    : pick?.bot.name
  const oldLabel = exporting
    ? folder
      ? getRuntimePathBasename(folder.path)
      : t('bots.import.oldBot', 'Old bot')
    : pick
      ? BOT_IMPORT_APP_LABELS[pick.source.app]
      : t('bots.import.oldBot', 'Old bot')

  const back = () => {
    if (view === 'export' && picks.length > 0) {
      setTypedName(null)
      setView('pick')
      setCopying(false)
    } else {
      props.onBack()
    }
  }
  const copy = () => {
    clipboard.writeText(BOT_IMPORT_EXPORT_PROMPT).then(
      () => setCopied(true),
      () => triggerError()
    )
  }

  const pickList = (
    <>
      <View className="flex-row items-center gap-2 px-4 pt-6 pb-2">
        <Text
          variant="footnote"
          tone="muted"
          accessibilityRole="header"
          numberOfLines={1}
          className="shrink"
        >
          {t('bots.import.bringOver', 'Bring over')}
        </Text>
        <View className="flex-1" />
        <Text variant="footnote" tone="muted" numberOfLines={1} className="shrink">
          {read.status === 'loading'
            ? t('bots.import.lookingOn', 'Looking on {{host}}…', { host: props.hostLabel })
            : t('bots.import.foundOn', '{{count}} found on {{host}}', {
                count: picks.length,
                host: props.hostLabel
              })}
        </Text>
      </View>
      {/* Old rows: each pick is a radio, which the Paper row can't report. */}
      <ListGroup separatorInset={PICK_INSET}>
        {picks.map((entry) => {
          const key = pickKey(entry)
          return (
            <OldListRow
              key={key}
              // The app it comes from, so OpenClaw and Hermes bots tell apart at a glance.
              leading={
                <View className="size-10 items-center justify-center rounded-md bg-fill">
                  <MobileAgentIcon agentId={entry.source.app} size={24} />
                </View>
              }
              title={entry.bot.name}
              emphasis="content"
              subtitle={botImportPickDetail(entry, t)}
              selected={pick !== null && key === pickKey(pick)}
              onPress={() => {
                setPickedKey(key)
                setTypedName(null)
                setCopying(false)
              }}
            />
          )
        })}
        <OldListRow
          key="other-app"
          leading={
            <View className="size-10 items-center justify-center rounded-md bg-fill">
              <Icon icon={Plus} size={20} color={colors.mutedForeground} />
            </View>
          }
          title={t('bots.import.otherApp', 'Another app…')}
          navigates
          onPress={() => {
            setTypedName(null)
            setView('export')
          }}
        />
      </ListGroup>
    </>
  )

  const main = (
    <View className="flex-1">
      <SheetHeader
        title={t('bots.import.title', 'Import from another app')}
        onBack={{ label: t('common.back', 'Back'), onPress: back }}
        {...(again
          ? {
              trailingButtons: (
                <NavBarButton
                  ref={menuAnchor}
                  icon={Ellipsis}
                  accessibilityLabel={t('bots.import.more', 'More actions')}
                  onPress={() => setMenuOpen(true)}
                />
              )
            }
          : {
              trailing: {
                label: t('bots.new.create', 'Create'),
                onPress: () => importFrom && canCreate && props.onCreate(trimmed, importFrom),
                disabled: !canCreate,
                busy: props.creating
              }
            })}
      />
      <ScrollView
        className="flex-1"
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <MobileBotImportHero
          oldName={oldName}
          oldLabel={oldLabel}
          picture={props.picture}
          existing={existing}
        />
        {exporting ? (
          <MobileBotImportExportSteps
            noneFound={nothingFound && read.status === 'ready'}
            copied={copied}
            onCopy={copy}
            folder={folder}
            onRemoveFolder={() => setFolder(null)}
            onChooseFolder={props.client ? () => pager.open('folder') : null}
          />
        ) : (
          pickList
        )}
        {again ? null : (
          <View className="gap-6 pt-6">
            <TextField
              label={t('bots.picture.nameLabel', 'Bot name')}
              value={name}
              onChangeText={setTypedName}
              placeholder={
                pick?.bot.importedAs
                  ? t('bots.import.nameAnother', 'Name a new bot')
                  : t('bots.new.namePlaceholder', 'Name your bot')
              }
              maxLength={BOT_NAME_MAX_LENGTH}
              autoFocus={copying}
              autoCorrect={false}
              returnKeyType="done"
            />
            {exporting && folder ? (
              <TextArea
                label={t('bots.import.replyLabel', 'Its reply')}
                value={reply}
                onChangeText={setReply}
                maxLength={BOT_IMPORT_REPLY_MAX}
                placeholder={t('bots.import.replyPlaceholder', 'Paste its reply, if it wrote one')}
              />
            ) : null}
          </View>
        )}
        {again ? null : (
          <View className="-mx-4">
            <ListSection>{props.pickerRows}</ListSection>
          </View>
        )}
        {again ? null : props.pickerNote}
        {read.status === 'failed' ? props.updateNotice : null}
        {props.error ? <SettingsNote error>{props.error}</SettingsNote> : null}
        {again ? null : (
          <SettingsNote>{t('bots.import.keysStay', 'Keys and logins stay behind')}</SettingsNote>
        )}
      </ScrollView>
      {again ? (
        <View className="pt-3">
          <Button
            size="lg"
            label={t('bots.import.update', 'Update {{bot}}', { bot: again.name })}
            disabled={!update}
            onPress={() => update?.()}
          />
        </View>
      ) : null}
      <Menu
        visible={menuOpen && again !== null}
        anchorRef={menuAnchor}
        onClose={() => setMenuOpen(false)}
        groups={[
          [
            {
              label: t('bots.import.makeNew', 'Make a new bot instead'),
              icon: Plus,
              closeBeforePress: true,
              onPress: () => {
                setTypedName(null)
                setCopying(true)
              }
            }
          ]
        ]}
      />
    </View>
  )

  return (
    <BottomDrawer
      visible={props.visible}
      onClose={props.onClose}
      onAfterClose={() => {
        pager.forget()
        props.onAfterClose?.()
      }}
      fillAvailable
      contentScrollable={false}
      dragContentToDismiss={false}
    >
      <OptionPager
        pager={pager}
        main={main}
        page={
          pager.page === 'folder' ? (
            <HostFolderBrowserPage
              client={props.client}
              hostLabel={props.hostLabel}
              // The old bot saves its copy in Downloads.
              openChild="Downloads"
              onBack={pager.close}
              onPick={(picked) => {
                setFolder(picked)
                pager.close()
              }}
            />
          ) : null
        }
        fill
      />
    </BottomDrawer>
  )
}
