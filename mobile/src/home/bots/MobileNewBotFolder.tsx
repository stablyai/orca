import { useState } from 'react'
import { View } from 'react-native'
import { Check, Users } from 'lucide-react-native'
import type { BotFolderMirror } from '../../../../src/shared/bots/folders/bot-folder-mirror'
import { createBotFolderMirror } from '../../../../src/shared/bots/folders/bot-folder-create-mirror'
import { folderNameKey } from '../../../../src/shared/bots/folders/bot-folder-name-key'
import { createNonSecureContextUuid } from '../../../../src/shared/identifiers/non-secure-context-uuid'
import { MobileBotAvatar } from '../../bots/avatars/MobileBotAvatar'
import type { MobileBotAvatarSource } from '../../bots/host-bot-row-facts'
import { readHostBots } from '../../bots/core/host-bots-read'
import { groupStylesSheet } from '../../bots/mobile-bot-group-styles'
import { BottomDrawer } from '../../components/bottom-drawer/BottomDrawer'
import { TextField } from '../../components/composer-input/TextField'
import { LIST_FACE_INSET, LIST_FACE_SLOT, ListGroup, ListRow } from '../../components/list/ListGroup'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { SettingsNote } from '../../settings/settings-screen-frame'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { hostViewSettingsWrite } from '../../host-screen/host-screen-operations'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useThemedStyles } from '../../theme/themed-styles'

export type NewFolderMember = {
  key: string
  name: string
  kind: 'bot' | 'group'
  avatar?: MobileBotAvatarSource
}

/** New folder on one computer: a name, then that computer's bots and group chats. */
export function MobileNewBotFolder({
  client,
  computerKey,
  folders,
  members,
  connected,
  onClose,
  onCreated
}: {
  client: RpcClient
  computerKey: string
  folders: BotFolderMirror | undefined
  members: readonly NewFolderMember[]
  /** False once that computer drops: Create must not report a folder it could not store. */
  connected: () => boolean
  onClose: () => void
  onCreated: () => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(groupStylesSheet)
  const [name, setName] = useState('')
  const [selected, setSelected] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const memberKeys = new Set(members.map((member) => member.key))
  const picked = selected.filter((key) => memberKeys.has(key))
  const named = name.trim()
  const taken =
    named.length > 0 &&
    (folders?.folders.some((folder) => folderNameKey(folder.name) === folderNameKey(named)) ??
      false)
  const missing = !named
    ? t('bots.folders.nameIt', 'Name the folder')
    : taken
      ? t('bots.folders.nameTaken', 'That name is already used')
      : picked.length === 0
        ? t('bots.folders.pickOne', 'Pick at least one bot')
        : null
  const toggle = (key: string) => {
    setSelected((current) =>
      current.includes(key) ? current.filter((item) => item !== key) : [...current, key]
    )
  }
  const save = async () => {
    if (busy || missing) {
      return
    }
    if (!connected() || client.getState?.() !== 'connected') {
      setError(t('bots.folders.saveFailed', 'Could not save the folder on this computer.'))
      return
    }
    const id = createNonSecureContextUuid()
    const created = createBotFolderMirror(folders, { id, name: named, keys: picked })
    if (!created.ok) {
      setError(t('bots.folders.nameTaken', 'That name is already used'))
      return
    }
    setBusy(true)
    setError(null)
    try {
      const reply = await hostViewSettingsWrite.request(client, {
        botSidebarFolders: created.mirror
      })
      const read = reply.ok ? await readHostBots(client, computerKey) : null
      const saved =
        reply.ok &&
        connected() &&
        read?.kind === 'bots' &&
        read.folders?.folders.some((folder) => folder.id === id)
      if (!saved) {
        setError(t('bots.folders.saveFailed', 'Could not save the folder on this computer.'))
        setBusy(false)
        return
      }
      onCreated()
    } catch {
      setError(t('bots.folders.saveFailed', 'Could not save the folder on this computer.'))
      setBusy(false)
    }
  }
  return (
    <BottomDrawer visible dismissible={!busy} onClose={onClose}>
      <SheetHeader
        title={t('bots.folders.new', 'New folder')}
        leading={{
          label: t('bots.groups.cancel', 'Cancel'),
          onPress: onClose,
          disabled: busy
        }}
        trailing={{
          label: t('bots.groups.create', 'Create'),
          onPress: () => void save(),
          disabled: missing !== null,
          busy
        }}
      />
      <View style={styles.nameField}>
        <TextField
          value={name}
          onChangeText={setName}
          editable={!busy}
          placeholder={t('bots.folders.namePlaceholder', 'Folder name')}
          maxLength={100}
        />
      </View>
      {members.length > 0 ? (
        <ListGroup separatorInset={LIST_FACE_INSET}>
          {members.map((member) => {
            const checked = selected.includes(member.key)
            return (
              <ListRow
                key={member.key}
                title={member.name}
                emphasis="content"
                subtitle={
                  member.kind === 'group' ? t('bots.folders.group', 'Group') : undefined
                }
                subtitleLines={1}
                leading={
                  member.avatar ? (
                    <MobileBotAvatar avatar={member.avatar} size={LIST_FACE_SLOT} />
                  ) : (
                    <Users size={LIST_FACE_SLOT} color={colors.textMuted} />
                  )
                }
                accessory={
                  checked ? (
                    <Check size={17} color={colors.textPrimary} strokeWidth={2.4} />
                  ) : (
                    <View style={styles.checkSpace} />
                  )
                }
                checked={checked}
                accessibilityRole="checkbox"
                disabled={busy}
                onPress={() => toggle(member.key)}
              />
            )
          })}
        </ListGroup>
      ) : (
        <SettingsNote>
          {t('bots.folders.noBots', 'No bots on this computer yet.')}
        </SettingsNote>
      )}
      {missing ? <SettingsNote>{missing}</SettingsNote> : null}
      {error ? <SettingsNote error>{error}</SettingsNote> : null}
    </BottomDrawer>
  )
}
