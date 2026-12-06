// Import's "Another app…": copy the message that asks the old bot to copy its own files to Downloads, then give
// the new bot the folder it made on the bot's computer; its reply goes with the name. The desktop's ImportBotExportFields.
import { useState } from 'react'
import { ChevronDown, Copy, Folder, FolderPlus, MessageSquareText, X } from 'lucide-react-native'
import { DisclosureChevron } from '../components/list/DisclosureChevron'
import { LIST_LEADING_INSET, ListRow } from '../components/list/ListGroup'
import { ListStepMark } from '../components/list/ListStepMark'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { SettingsNote, SettingsSection } from '../settings/settings-screen-frame'
import { IconButton } from '../ui/components/IconButton'
import { Text } from '../ui/components/Text'
import { Icon } from '../ui/icon'
import { useUiColors } from '../ui/theme/use-ui-colors'
import { getRuntimePathBasename } from '../../../src/shared/file-access/cross-platform-path'
import { BOT_IMPORT_EXPORT_PROMPT } from '../../../src/shared/bots/bot-import'
import type { HostFolder } from '../host-folders/HostFolderBrowserPage'

export function MobileBotImportExportSteps(props: {
  /** The computer was read and had no other-app bots. */
  noneFound: boolean
  copied: boolean
  onCopy: () => void
  folder: HostFolder | null
  onRemoveFolder: () => void
  /** Null while the computer can't be reached. */
  onChooseFolder: (() => void) | null
}) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const [seeMessage, setSeeMessage] = useState(false)
  const { copied, folder } = props
  return (
    <>
      {props.noneFound ? (
        <SettingsNote>
          {t(
            'bots.import.noneFoundNote',
            'No bots found in OpenClaw (~/.openclaw), Hermes (~/.hermes) or OpenBot.'
          )}
        </SettingsNote>
      ) : null}
      <SettingsSection separatorInset={LIST_LEADING_INSET}>
        <ListRow
          key="send"
          leading={<ListStepMark n={1} done={copied} />}
          title={t('bots.import.sendStep', 'Send your old bot this message')}
          wrapTitle
        />
        <ListRow
          key="copy"
          leading={<Icon icon={Copy} size={20} color={colors.mutedForeground} />}
          title={
            copied
              ? t('bots.import.copyAgain', 'Copy again')
              : t('bots.import.copyMessage', 'Copy message')
          }
          onPress={props.onCopy}
        />
        <ListRow
          key="see"
          leading={<Icon icon={MessageSquareText} size={20} color={colors.mutedForeground} />}
          title={t('bots.import.seeMessage', 'See the message')}
          accessory={
            <DisclosureChevron expanded={seeMessage} collapsedDeg={0} expandedDeg={180}>
              <Icon icon={ChevronDown} size={20} color={colors.faintForeground} />
            </DisclosureChevron>
          }
          onPress={() => setSeeMessage(!seeMessage)}
        />
        {seeMessage ? (
          // Under its row's title, as a subtitle sits.
          <Text
            key="message"
            variant="footnote"
            tone="muted"
            className="py-3 pr-4 pl-13"
            selectable
          >
            {BOT_IMPORT_EXPORT_PROMPT}
          </Text>
        ) : null}
        <ListRow
          key="add"
          leading={<ListStepMark n={2} done={folder !== null} />}
          title={t('bots.import.addStep', 'Add the folder it made')}
          wrapTitle
        />
        {folder ? (
          <ListRow
            key="folder"
            leading={<Icon icon={Folder} size={20} color={colors.mutedForeground} />}
            title={folder.shown}
            subtitle={
              folder.count === 1
                ? t('bots.import.folderItems_one', '{{count}} item', { count: folder.count })
                : t('bots.import.folderItems_other', '{{count}} items', { count: folder.count })
            }
            accessory={
              <IconButton
                icon={X}
                accessibilityLabel={t('bots.import.removePath', 'Remove {{name}}', {
                  name: getRuntimePathBasename(folder.path)
                })}
                onPress={props.onRemoveFolder}
              />
            }
          />
        ) : null}
        <ListRow
          key="choose"
          leading={<Icon icon={FolderPlus} size={20} color={colors.mutedForeground} />}
          title={
            folder
              ? t('bots.import.chooseAnother', 'Choose another folder…')
              : t('bots.import.chooseFolderRow', 'Choose a folder…')
          }
          navigates
          disabled={props.onChooseFolder === null}
          {...(props.onChooseFolder ? { onPress: props.onChooseFolder } : {})}
        />
      </SettingsSection>
    </>
  )
}
