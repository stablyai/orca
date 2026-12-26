import { useState, type ReactNode } from 'react'
import { ListRow } from '../components/list/ListGroup'
import { MobileSwitch } from '../components/controls/MobileSwitch'
import { ConfirmModal } from '../components/sheets/ConfirmModal'
import { PickerModal, type PickerOption } from '../components/sheets/PickerModal'
import { TextInputModal } from '../components/sheets/TextInputModal'
import type { Translate } from '../i18n/mobile-i18n'
import {
  getBranchPrefixIssue,
  normalizeBranchPrefix
} from '../../../src/shared/git/branches/branch-prefix'
import type { HostOwnedSettings } from '../../../src/shared/settings/host-owned-settings'
import { SettingsNote, SettingsSection } from './settings-screen-frame'
import type { HostChatSettingKey, HostChatSettings } from './host-chat-settings-model'

type BranchPrefix = HostOwnedSettings['branchPrefix']
const DELETION_KEYS = [
  'deleteOrcaChatsWithWorkspace',
  'deleteAgentTranscriptsWithWorkspace',
  'deleteChatHistoryWithWorkspace'
] as const
type DeletionKey = (typeof DELETION_KEYS)[number]

/** Turning a history cleanup switch off. */
export function isCleanupOptOut(key: HostChatSettingKey, value: unknown): boolean {
  return value === false && DELETION_KEYS.some((deletionKey) => deletionKey === key)
}

/** Whether a write reply holds a chosen value; a combined cleanup choice also covers the parts a newer host reports. */
export function replyKeeps(
  reply: HostChatSettings,
  key: HostChatSettingKey,
  value: unknown
): boolean {
  const covered: readonly HostChatSettingKey[] =
    key === 'deleteChatHistoryWithWorkspace' ? DELETION_KEYS : [key]
  return covered.every(
    (name) => reply[name] === value || (name !== key && reply[name] === undefined)
  )
}

type Write = (change: Partial<HostChatSettings>) => void

const BRANCH_PREFIXES: readonly BranchPrefix[] = ['git-username', 'custom', 'none']

function branchPrefixLabel(prefix: BranchPrefix, t: Translate): string {
  switch (prefix) {
    case 'git-username':
      return t('settings.hostWorkspaceSettings.prefixGitUsername', 'Git username')
    case 'custom':
      return t('settings.hostWorkspaceSettings.prefixCustom', 'Custom')
    case 'none':
      return t('settings.hostWorkspaceSettings.prefixNone', 'None')
  }
}

type DeletionCopy = { title: string; footer: string; confirmTitle: string; confirmMessage: string }

// The desktop's Agents > Behavior wording; the section title says "when a workspace is deleted".
function deletionCopy(key: DeletionKey, t: Translate): DeletionCopy {
  switch (key) {
    case 'deleteOrcaChatsWithWorkspace':
      return {
        title: t('settings.hostWorkspaceSettings.orcaChatsTitle', 'Delete Orca chats'),
        footer: t(
          'settings.hostWorkspaceSettings.orcaChatsFooter',
          'Orca chats from deleted workspaces are removed automatically to free disk space. They can’t be recovered.'
        ),
        confirmTitle: t(
          'settings.hostWorkspaceSettings.orcaChatsConfirmTitle',
          'Delete Orca chats from deleted workspaces?'
        ),
        confirmMessage: t(
          'settings.hostWorkspaceSettings.orcaChatsConfirmMessage',
          'Orca will delete its chats from workspaces that no longer exist, including ones deleted before today. Chats from workspaces you still have are kept. Deleted chats can’t be recovered.'
        )
      }
    case 'deleteAgentTranscriptsWithWorkspace':
      return {
        title: t(
          'settings.hostWorkspaceSettings.transcriptsTitle',
          'Delete Claude Code and Codex history'
        ),
        footer: t(
          'settings.hostWorkspaceSettings.transcriptsFooter',
          'Claude Code and Codex transcripts from deleted workspaces are removed automatically to free disk space. They can’t be recovered.'
        ),
        confirmTitle: t(
          'settings.hostWorkspaceSettings.transcriptsConfirmTitle',
          'Delete Claude Code and Codex history from deleted workspaces?'
        ),
        confirmMessage: t(
          'settings.hostWorkspaceSettings.transcriptsConfirmMessage',
          'Orca will delete Claude Code and Codex chats from workspaces that no longer exist, including ones deleted before today. Chats from workspaces you still have are kept. Deleted chats can’t be recovered.'
        )
      }
    case 'deleteChatHistoryWithWorkspace':
      return {
        title: t('settings.hostWorkspaceSettings.historyTitle', 'Delete agent history'),
        footer: t(
          'settings.hostWorkspaceSettings.historyFooter',
          'Orca, Claude Code and Codex chats from deleted workspaces are removed automatically to free disk space. They can’t be recovered.'
        ),
        confirmTitle: t(
          'settings.hostWorkspaceSettings.historyConfirmTitle',
          'Delete agent history from deleted workspaces?'
        ),
        confirmMessage: t(
          'settings.hostWorkspaceSettings.historyConfirmMessage',
          'Orca will delete Orca, Claude Code and Codex chats from workspaces that no longer exist, including ones deleted before today. Chats from workspaces you still have are kept. Deleted chats can’t be recovered.'
        )
      }
  }
}

/** An older host has only the combined switch; show it so it can still be turned off. */
export function deletionKeys(settings: HostChatSettings): DeletionKey[] {
  const split: DeletionKey[] = []
  if (settings.deleteOrcaChatsWithWorkspace !== undefined) {
    split.push('deleteOrcaChatsWithWorkspace')
  } else if (settings.deleteChatHistoryWithWorkspace !== undefined) {
    split.push('deleteChatHistoryWithWorkspace')
  }
  if (settings.deleteAgentTranscriptsWithWorkspace !== undefined) {
    split.push('deleteAgentTranscriptsWithWorkspace')
  }
  return split
}

function SwitchSection({
  sectionTitle,
  title,
  footer,
  value,
  disabled,
  onChange,
  testID
}: {
  sectionTitle?: string
  title: string
  footer: string
  value: boolean
  disabled: boolean
  onChange: (next: boolean) => void
  testID: string
}) {
  return (
    <SettingsSection title={sectionTitle} footer={footer}>
      <ListRow
        title={title}
        wrapTitle
        accessory={
          <MobileSwitch
            accessibilityLabel={title}
            value={value}
            disabled={disabled}
            onValueChange={onChange}
            testID={testID}
          />
        }
      />
    </SettingsSection>
  )
}

/** Workspace, branch-name and cleanup defaults a computer applies; each row shows only when it accepts the write. */
export function useHostWorkspaceSettingsSections({
  settings,
  write,
  connected,
  saving,
  hostName,
  hostPlatform,
  t
}: {
  settings: HostChatSettings | null
  write: Write
  /** Overlays close when the computer disconnects, so a pick can't go nowhere. */
  connected: boolean
  /** Rows stay disabled while a write is pending. */
  saving: boolean
  hostName: string | undefined
  /** Null applies the strictest (Windows) prefix rule. */
  hostPlatform: NodeJS.Platform | null
  t: Translate
}): { hasRows: boolean; sections: ReactNode; overlays: ReactNode } {
  const [prefixPickerOpen, setPrefixPickerOpen] = useState(false)
  // 'choose' is a Custom pick with no saved prefix: the mode is written only once one is entered.
  const [customPrefixOpen, setCustomPrefixOpen] = useState<false | 'edit' | 'choose'>(false)
  const [invalidPrefix, setInvalidPrefix] = useState(false)
  const [confirming, setConfirming] = useState<DeletionKey | null>(null)
  const [wasConnected, setWasConnected] = useState(connected)
  if (connected !== wasConnected) {
    setWasConnected(connected)
    if (!connected) {
      setPrefixPickerOpen(false)
      setCustomPrefixOpen(false)
      setConfirming(null)
    }
  }

  const nest = settings?.nestWorkspaces
  const refreshBase = settings?.refreshLocalBaseRefOnWorktreeCreate
  const prefix = settings?.branchPrefix
  // Both halves must be writable, or a custom pick would leave the prefix it names unset.
  const prefixEditable = prefix !== undefined && settings?.branchPrefixCustom !== undefined
  const customPrefix = settings?.branchPrefixCustom ?? ''
  const deletions = settings ? deletionKeys(settings) : []
  const hasRows =
    nest !== undefined || refreshBase !== undefined || prefixEditable || deletions.length > 0
  const confirmCopy = confirming ? deletionCopy(confirming, t) : null
  const prefixTitle = t('settings.hostWorkspaceSettings.branchPrefixTitle', 'Branch prefix')
  const customTitle = t('settings.hostWorkspaceSettings.customPrefixTitle', 'Custom prefix')
  const normalizedCustom = normalizeBranchPrefix(customPrefix)

  const sections = hasRows ? (
    <>
      {nest !== undefined ? (
        <SwitchSection
          sectionTitle={t('settings.hostWorkspaceSettings.workspacesTitle', 'Workspaces')}
          title={t('settings.hostWorkspaceSettings.nestTitle', 'Folder per project')}
          footer={t(
            'settings.hostWorkspaceSettings.nestFooter',
            'Create workspaces inside a repo-named subfolder.'
          )}
          value={nest}
          disabled={saving}
          onChange={(next) => write({ nestWorkspaces: next })}
          testID="host-workspace-nestWorkspaces"
        />
      ) : null}
      {refreshBase !== undefined ? (
        <SwitchSection
          sectionTitle={
            nest === undefined
              ? t('settings.hostWorkspaceSettings.workspacesTitle', 'Workspaces')
              : undefined
          }
          title={t('settings.hostWorkspaceSettings.refreshBaseTitle', 'Keep local main up to date')}
          footer={t(
            'settings.hostWorkspaceSettings.refreshBaseFooter',
            'When you create a workspace, Orca refreshes the remote base and safely fast-forwards your matching local branch, such as main or master. Orca skips the update if that branch has uncommitted changes or local-only commits.'
          )}
          value={refreshBase}
          disabled={saving}
          onChange={(next) => write({ refreshLocalBaseRefOnWorktreeCreate: next })}
          testID="host-workspace-refreshLocalBaseRefOnWorktreeCreate"
        />
      ) : null}
      {prefixEditable ? (
        <SettingsSection
          title={t('settings.hostWorkspaceSettings.branchNamesTitle', 'Branch names')}
          footer={
            invalidPrefix ? (
              <SettingsNote error>
                {t(
                  'settings.hostWorkspaceSettings.prefixInvalid',
                  'Prefix cannot contain spaces or special characters like ~ ^ : ? * [ \\'
                )}
              </SettingsNote>
            ) : prefix === 'custom' && normalizedCustom ? (
              t(
                'settings.hostWorkspaceSettings.prefixExample',
                'Branches will be named {{example}}',
                {
                  example: `${normalizedCustom}/feature`
                }
              )
            ) : (
              t(
                'settings.hostWorkspaceSettings.prefixFooter',
                'Prefix added to branch names when creating worktrees.'
              )
            )
          }
        >
          <ListRow
            title={prefixTitle}
            value={branchPrefixLabel(prefix, t)}
            picker
            disabled={saving}
            onPress={() => setPrefixPickerOpen(true)}
            testID="host-workspace-branch-prefix"
          />
          {prefix === 'custom' ? (
            <ListRow
              title={customTitle}
              value={customPrefix}
              navigates
              disabled={saving}
              onPress={() => setCustomPrefixOpen('edit')}
              testID="host-workspace-branch-prefix-custom"
            />
          ) : null}
        </SettingsSection>
      ) : null}
      {deletions.map((key, index) => {
        const copy = deletionCopy(key, t)
        return (
          <SwitchSection
            key={key}
            sectionTitle={
              index === 0
                ? t('settings.hostWorkspaceSettings.deletionTitle', 'When a workspace is deleted')
                : undefined
            }
            title={copy.title}
            footer={copy.footer}
            value={settings?.[key] === true}
            disabled={saving}
            // Turning it on deletes history from workspaces deleted before now, so it asks first.
            onChange={(next) => (next ? setConfirming(key) : write({ [key]: false }))}
            testID={`host-workspace-${key}`}
          />
        )
      })}
    </>
  ) : null

  const overlays = (
    <>
      <PickerModal<BranchPrefix>
        visible={connected && prefixPickerOpen && prefixEditable}
        title={prefixTitle}
        subtitle={hostName}
        options={BRANCH_PREFIXES.map((value): PickerOption<BranchPrefix> => ({
          value,
          label: branchPrefixLabel(value, t)
        }))}
        selected={prefix ?? 'git-username'}
        onSelect={(value) => {
          setInvalidPrefix(false)
          if (value === 'custom' && !customPrefix) {
            setCustomPrefixOpen('choose')
            return
          }
          write({ branchPrefix: value })
        }}
        onClose={() => setPrefixPickerOpen(false)}
      />
      <TextInputModal
        visible={connected && customPrefixOpen !== false}
        title={customTitle}
        subtitle={hostName}
        message={t(
          'settings.hostWorkspaceSettings.customPrefixMessage',
          'Branches start with this, then a slash.'
        )}
        defaultValue={customPrefix}
        placeholder={t('settings.hostWorkspaceSettings.customPrefixPlaceholder', 'e.g. feature')}
        allowEmpty
        onSubmit={(value) => {
          setCustomPrefixOpen(false)
          const invalid = getBranchPrefixIssue(value, hostPlatform) !== null
          setInvalidPrefix(invalid)
          if (invalid || (customPrefixOpen === 'choose' && !normalizeBranchPrefix(value))) {
            return
          }
          // One update, so the host never keeps Custom without the prefix.
          write(
            customPrefixOpen === 'choose'
              ? { branchPrefixCustom: value, branchPrefix: 'custom' }
              : { branchPrefixCustom: value }
          )
        }}
        onCancel={() => setCustomPrefixOpen(false)}
      />
      <ConfirmModal
        visible={connected && confirmCopy !== null}
        title={confirmCopy?.confirmTitle ?? ''}
        message={confirmCopy?.confirmMessage}
        confirmLabel={t('settings.hostWorkspaceSettings.turnOn', 'Turn on')}
        destructive
        onConfirm={() => {
          if (confirming) {
            write({ [confirming]: true })
          }
          setConfirming(null)
        }}
        onCancel={() => setConfirming(null)}
      />
    </>
  )

  return { hasRows, sections, overlays }
}
