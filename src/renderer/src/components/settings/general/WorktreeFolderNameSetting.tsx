import { useEffect, useId, useRef, useState } from 'react'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import {
  DEFAULT_WORKTREE_FOLDER_NAME_PATTERN,
  fillWorktreeFolderNamePattern,
  parseWorktreeFolderNamePattern,
  WORKTREE_FOLDER_NAME_PATTERN_MAX_LENGTH,
  type WorktreeFolderNamePatternIssue
} from '#shared/worktree/paths/worktree-folder-name-pattern'
import { Input } from '../../ui/input'
import { Label } from '../../ui/label'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { GENERAL_SETTING_ANCHORS } from './general-setting-anchors'
import { getGeneralWorkspaceSettingKeywords } from './general-search'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import {
  getHostSettingUnsupportedNote,
  getHostSettingUpdateFailedMessage,
  useHostSetting,
  useSettingsHostLabel
} from '../host-scope/use-host-setting'
import {
  beginWorktreeFolderNameWrite,
  createWorktreeFolderNameDraftState,
  editWorktreeFolderNameDraft,
  settleWorktreeFolderNameWrite,
  syncSavedWorktreeFolderNameDraft,
  type WorktreeFolderNameDraftState
} from './worktree-folder-name-draft'
import { useTranslate } from '@/i18n/use-translate'

type Translate = ReturnType<typeof useTranslate>

const PREVIEW_VALUES = { repo: 'my-repo', name: 'feature', salt: '' }

function describeIssue(issue: WorktreeFolderNamePatternIssue, t: Translate): string {
  switch (issue.kind) {
    case 'empty':
      return t(
        'settings.general.folder.folderNameIssue.empty',
        'Enter a pattern that includes {name}.'
      )
    case 'too-long':
      return t(
        'settings.general.folder.folderNameIssue.tooLong',
        'Use at most {{max}} characters.',
        {
          max: WORKTREE_FOLDER_NAME_PATTERN_MAX_LENGTH
        }
      )
    case 'unclosed-placeholder':
      return t('settings.general.folder.folderNameIssue.unclosed', 'Close each placeholder with }.')
    case 'stray-brace':
      return t(
        'settings.general.folder.folderNameIssue.strayBrace',
        'Remove the } that has no matching {.'
      )
    case 'unknown-placeholder':
      return t(
        'settings.general.folder.folderNameIssue.unknown',
        'Unknown placeholder {{placeholder}}. Use {repo}, {name} or {salt}.',
        { placeholder: `{${issue.placeholder}}` }
      )
    case 'duplicate-placeholder':
      return t(
        'settings.general.folder.folderNameIssue.duplicate',
        'Use {{placeholder}} only once.',
        {
          placeholder: `{${issue.placeholder}}`
        }
      )
    case 'missing-name':
      return t(
        'settings.general.folder.folderNameIssue.missingName',
        'Include {name} so every workspace gets its own folder.'
      )
    case 'invalid-character':
      return t(
        'settings.general.folder.folderNameIssue.invalidCharacter',
        'Folder names can only use letters, numbers, dots, dashes and underscores outside placeholders.'
      )
    case 'dot-dot':
      return t(
        'settings.general.folder.folderNameIssue.dotDot',
        'Folder names cannot contain "..".'
      )
  }
}

/** The host that creates a workspace names its folder, so the pattern is read and written on that host. */
export function WorktreeFolderNameSetting({
  hostScope,
  settings,
  updateSettings
}: {
  hostScope: SettingsHostScope
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const inputId = useId()
  const messageId = useId()
  const hostLabel = useSettingsHostLabel(hostScope.target)
  const pattern = useHostSetting({
    owner: hostScope.target,
    settingKey: 'worktreeFolderNamePattern',
    localSettings: settings,
    updateLocalSettings: updateSettings,
    updateFailedMessage: getHostSettingUpdateFailedMessage(hostLabel, t)
  })
  const saved =
    pattern.setting.state === 'ready' ? pattern.setting.value : DEFAULT_WORKTREE_FOLDER_NAME_PATTERN
  // Drafts keep an invalid pattern on screen without saving it; failed writes restore the last confirmed value.
  const [draft, setDraft] = useState(saved)
  const draftStateRef = useRef<WorktreeFolderNameDraftState | null>(null)
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])
  useEffect(() => {
    if (!draftStateRef.current) {
      draftStateRef.current = createWorktreeFolderNameDraftState(saved)
    } else if (syncSavedWorktreeFolderNameDraft(draftStateRef.current, saved)) {
      setDraft(saved)
    }
  }, [saved])
  const parsed = parseWorktreeFolderNamePattern(draft)
  const unsupported =
    pattern.setting.state === 'unsupported' ||
    (pattern.setting.state === 'ready' && pattern.readOnly)
  const description = t(
    'settings.general.folder.folderNameDescription',
    'Name new workspace folders from {repo}, {name} and {salt}.'
  )

  return (
    <SearchableSetting
      id={GENERAL_SETTING_ANCHORS.folderName}
      title={t('settings.general.folder.folderName', 'Folder name')}
      description={description}
      keywords={getGeneralWorkspaceSettingKeywords(GENERAL_SETTING_ANCHORS.folderName)}
      className="space-y-2 py-3"
    >
      <div className="space-y-0.5">
        <Label htmlFor={inputId}>{t('settings.general.folder.folderName', 'Folder name')}</Label>
        <p className="text-xs text-muted-foreground">
          {unsupported
            ? getHostSettingUnsupportedNote(hostLabel, t)
            : t(
                'settings.general.folder.folderNameHelp',
                '{repo} is the project folder, {name} the workspace name and {salt} the -2, -3 Orca adds when a name is taken (added at the end if left out).'
              )}
        </p>
      </div>
      <Input
        id={inputId}
        value={draft}
        onChange={(event) => {
          const next = event.target.value
          setDraft(next)
          if (!draftStateRef.current) {
            draftStateRef.current = createWorktreeFolderNameDraftState(saved)
          }
          const state = draftStateRef.current
          if (parseWorktreeFolderNamePattern(next).ok) {
            const writeId = beginWorktreeFolderNameWrite(state, next)
            void pattern.update(next).then((ok) => {
              const restored = settleWorktreeFolderNameWrite(state, writeId, next, ok)
              if (restored !== null && mountedRef.current) {
                setDraft(restored)
              }
            })
          } else {
            editWorktreeFolderNameDraft(state, next)
          }
        }}
        placeholder={DEFAULT_WORKTREE_FOLDER_NAME_PATTERN}
        aria-invalid={!parsed.ok}
        aria-describedby={messageId}
        variant="code"
        className="max-w-xs"
        readOnly={unsupported || pattern.setting.state !== 'ready' || !hostScope.available}
      />
      <p
        id={messageId}
        className={`text-xs ${parsed.ok ? 'text-muted-foreground' : 'text-destructive'}`}
      >
        {parsed.ok
          ? t('settings.general.folder.folderNamePreview', 'Example: {{folder}}', {
              folder: fillWorktreeFolderNamePattern(parsed.parts, PREVIEW_VALUES)
            })
          : describeIssue(parsed.issue, t)}
      </p>
    </SearchableSetting>
  )
}
