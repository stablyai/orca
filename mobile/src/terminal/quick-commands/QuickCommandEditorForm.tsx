import { useState, type ReactNode } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react-native'
import { MobileAgentIcon } from '../../components/icons/MobileAgentIcon'
import { ChevronRightGlyph } from '../../ui/glyphs'
import { Icon } from '../../ui/icon'
import { ListRow } from '../../ui/components/ListRow'
import { SegmentedControl } from '../../ui/components/SegmentedControl'
import { SheetField, SheetForm } from '../../ui/components/sheet-form'
import { Text } from '../../ui/components/Text'
import { TextArea, TextField } from '../../ui/components/TextField'
import { MotionSurface, Pressable, View } from '../../ui/primitives'
import { pressFillStyle } from '../../ui/press'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import { HostUpdateNotice } from '../../host-update-notice/HostUpdateNotice'
import { getQuickCommandAgentLabel } from './quick-commands'
import { getTerminalQuickCommandBodySize } from '../../../../src/shared/terminal/quick-commands/terminal-quick-command-prompt-limit'
import {
  MAX_QUICK_COMMAND_LABEL_LENGTH,
  MAX_QUICK_COMMAND_TERMINAL_TEXT_LENGTH
} from '../../../../src/shared/terminal/quick-commands/terminal-quick-commands'

import { type QuickCommandDraft, isQuickCommandDraftPromptTooLong } from './quick-command-draft'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'

type Props = {
  draft: QuickCommandDraft
  error: string | null
  // A mobile session lives in one repo, so "Project" scope means the current
  // worktree's repo — no cross-repo picker like desktop.
  repoId: string | null
  repoName: string | null
  agentPromptMaxLength: number | null
  onChange: (patch: Partial<QuickCommandDraft>) => void
  onOpenAgentPicker: () => void
}

// Paper's form footer note: footnote, muted, or danger for a refusal.
function Note({ error = false, children }: { error?: boolean; children: ReactNode }) {
  return (
    <Text variant="footnote" tone={error ? 'danger' : 'muted'}>
      {children}
    </Text>
  )
}

// The editor's body; Cancel and Save live in the sheet's header.
export function QuickCommandEditorForm({
  draft,
  error,
  repoId,
  repoName,
  agentPromptMaxLength,
  onChange,
  onOpenAgentPicker
}: Props) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const [advancedOpen, setAdvancedOpen] = useState(draft.scope.type === 'repo')
  const isAgent = draft.action === 'agent-prompt'
  const promptTooLong = isQuickCommandDraftPromptTooLong(draft, agentPromptMaxLength)
  const promptSize = getTerminalQuickCommandBodySize(
    'agent-prompt',
    draft.prompt,
    agentPromptMaxLength
  )
  const appendEnterTitle = t('session.quickCommandEditorForm.appendEnter', 'Append Enter')

  return (
    <View className="pb-4">
      <SheetForm>
        {/* A failed save shows under the header, beside the Save the user just tapped. */}
        {error ? <Note error>{error}</Note> : null}
        <TextField
          label={t('session.quickCommandEditorForm.label', 'Label')}
          value={draft.label}
          onChangeText={(label) => onChange({ label })}
          placeholder={t('session.quickCommandEditorForm.labelPlaceholder', 'Start dev server')}
          autoCapitalize="none"
          autoCorrect={false}
          maxLength={MAX_QUICK_COMMAND_LABEL_LENGTH}
        />

        <SheetField label={t('session.quickCommandEditorForm.action', 'Action')}>
          <SegmentedControl
            segments={[
              {
                value: 'terminal-command',
                label: t('session.quickCommandEditorForm.terminalCommand', 'Terminal Command')
              },
              {
                value: 'agent-prompt',
                label: t('session.quickCommandEditorForm.agentPrompt', 'Agent Prompt')
              }
            ]}
            selected={draft.action}
            onSelect={(action) => onChange({ action })}
          />
        </SheetField>

        {isAgent ? (
          // Paper's select field: the value on the fill, a 20 chevron trailing.
          <SheetField label={t('session.quickCommandEditorForm.agent', 'Agent')}>
            <Pressable
              onPress={onOpenAgentPicker}
              accessibilityRole="button"
              accessibilityLabel={t('session.quickCommandEditorForm.agent', 'Agent')}
            >
              {({ pressed }) => (
                <MotionSurface
                  className="h-11 flex-row items-center gap-2 rounded-md px-3"
                  style={pressFillStyle(pressed, colors.fillPressed, colors.fill)}
                >
                  {draft.agent ? <MobileAgentIcon agentId={draft.agent} size={20} /> : null}
                  <Text
                    tone={draft.agent ? 'foreground' : 'faint'}
                    numberOfLines={1}
                    className="min-w-0 flex-1"
                  >
                    {draft.agent
                      ? getQuickCommandAgentLabel(draft.agent)
                      : t('session.quickCommandEditorForm.chooseAgent', 'Choose agent')}
                  </Text>
                  <Icon icon={ChevronRightGlyph} size={20} color={colors.faintForeground} />
                </MotionSurface>
              )}
            </Pressable>
          </SheetField>
        ) : null}

        <View className="gap-2">
          <TextArea
            mono={!isAgent}
            label={
              isAgent
                ? t('session.quickCommandEditorForm.prompt', 'Prompt')
                : t('session.quickCommandEditorForm.commandText', 'Command Text')
            }
            value={isAgent ? draft.prompt : draft.command}
            onChangeText={(text) => onChange(isAgent ? { prompt: text } : { command: text })}
            placeholder={
              isAgent
                ? t(
                    'session.quickCommandEditorForm.promptPlaceholder',
                    'Ask the agent to investigate this workspace'
                  )
                : 'npm run dev'
            }
            autoCapitalize="none"
            autoCorrect={false}
            // Why: maxLength drops the tail of a paste silently, so prompts show a refusal instead.
            maxLength={isAgent ? undefined : MAX_QUICK_COMMAND_TERMINAL_TEXT_LENGTH}
          />
          {promptTooLong ? (
            <>
              {/* Why static text in the alert: a live count would re-announce on every keystroke. */}
              {promptSize.olderHostCap ? (
                <View
                  accessibilityRole="alert"
                  accessibilityLiveRegion="polite"
                  className="overflow-hidden rounded-md bg-fill"
                >
                  <HostUpdateNotice
                    variant="row"
                    feature={t(
                      'session.quickCommandEditorForm.longerPromptsNeedNewerOrca',
                      'Too long for this computer. Longer prompts need a newer version.'
                    )}
                  />
                </View>
              ) : (
                <Note error>
                  {t('session.quickCommandEditorForm.promptTooLong', 'Too long to save.')}
                </Note>
              )}
              <Note>
                {promptSize.unit === 'bytes'
                  ? t(
                      'session.quickCommandEditorForm.promptSizeKilobytes',
                      '{{used}} KB / {{max}} KB',
                      {
                        used: Math.ceil(promptSize.used / 1024).toLocaleString(intlLocale),
                        max: Math.ceil(promptSize.max / 1024).toLocaleString(intlLocale)
                      }
                    )
                  : t(
                      'session.quickCommandEditorForm.promptSizeCharacters',
                      '{{used}} / {{max}} characters',
                      {
                        used: promptSize.used.toLocaleString(intlLocale),
                        max: promptSize.max.toLocaleString(intlLocale)
                      }
                    )}
              </Note>
            </>
          ) : isAgent ? (
            <Note>
              {t(
                'session.quickCommandEditorForm.promptHint',
                'Supports skills, file paths, and built-in commands.'
              )}
            </Note>
          ) : null}
        </View>

        <View className="gap-2">
          {/* Not in Paper: a disclosure header, drawn as a field label with a chevron. */}
          <Pressable
            className="flex-row items-center gap-1 self-start"
            hitSlop={12}
            onPress={() => setAdvancedOpen((open) => !open)}
            accessibilityRole="button"
            accessibilityLabel={t('session.quickCommandEditorForm.advanced', 'Advanced')}
            accessibilityState={{ expanded: advancedOpen }}
          >
            <Text variant="footnote" tone="muted">
              {t('session.quickCommandEditorForm.advanced', 'Advanced')}
            </Text>
            <Icon
              icon={advancedOpen ? ChevronDown : ChevronRight}
              size={16}
              color={colors.mutedForeground}
            />
          </Pressable>
          {advancedOpen ? (
            <>
              {!isAgent ? (
                <View className="overflow-hidden rounded-md bg-fill">
                  <ListRow
                    title={appendEnterTitle}
                    subtitle={t(
                      'session.quickCommandEditorForm.appendEnterDescription',
                      'Submit immediately instead of only inserting text.'
                    )}
                    subtitleLines={2}
                    toggle={{
                      accessibilityLabel: appendEnterTitle,
                      value: draft.appendEnter,
                      onValueChange: (appendEnter) => onChange({ appendEnter })
                    }}
                  />
                </View>
              ) : null}
              <SegmentedControl
                segments={[
                  {
                    value: 'global',
                    label: t('session.quickCommandEditorForm.globalScope', 'Global')
                  },
                  {
                    value: 'repo',
                    label: t('session.quickCommandEditorForm.projectScope', 'Project'),
                    disabled: repoId === null
                  }
                ]}
                selected={draft.scope.type}
                onSelect={(scopeType) =>
                  onChange({
                    scope:
                      scopeType === 'repo' && repoId ? { type: 'repo', repoId } : { type: 'global' }
                  })
                }
              />
              {draft.scope.type === 'repo' && repoName ? <Note>{repoName}</Note> : null}
            </>
          ) : null}
        </View>
      </SheetForm>
    </View>
  )
}
