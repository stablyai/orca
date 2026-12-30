import type React from 'react'
import { useId, useRef, useState } from 'react'
import type { SourceControlAiSettings } from '../../../../../../shared/source-control/ai/settings/source-control-ai-settings-types'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../ui/select'
import {
  CUSTOM_COMMAND_MODE_INHERIT,
  CUSTOM_COMMAND_MODE_REPO
} from './repository-source-control-ai-labels'
import { useTranslate } from '@/i18n/use-translate'
import { useSaveBeforeWindowClose } from '@/app-shell/shutdown/use-save-before-window-close'
import { useSaveOnClose } from '@/app-shell/shutdown/use-save-on-close'

type RepositorySourceControlAiCustomCommandProps = {
  /** Deep-link anchor, so a failing repo command can open Settings on this row. */
  sectionId: string
  value: string | undefined
  source: SourceControlAiSettings
  // onChange drafts the value locally (per keystroke); onCommit persists it (on blur / mode change).
  onChange: (value: string | undefined) => void
  onCommit: (value: string | undefined) => void | Promise<void>
}

function isRepoCommand(value: string | undefined): boolean {
  return typeof value === 'string' && value.trim().length > 0
}

export function RepositorySourceControlAiCustomCommand({
  sectionId,
  value,
  source,
  onChange,
  onCommit
}: RepositorySourceControlAiCustomCommandProps): React.JSX.Element {
  const t = useTranslate()
  const selectId = useId()
  // Retain empty Repository command intent so selecting that mode cannot snap back before typing.
  const [forceRepoMode, setForceRepoMode] = useState(false)
  const dirtySectionRef = useRef<string | null>(null)
  const commitValue = (nextValue: string | undefined): void | Promise<void> => {
    dirtySectionRef.current = null
    return onCommit(nextValue)
  }
  const commitPending = async (): Promise<void> => {
    if (dirtySectionRef.current !== sectionId) {
      return
    }
    await commitValue(value || undefined)
  }
  useSaveBeforeWindowClose(value, commitPending)
  useSaveOnClose(() => void commitPending())
  const hasRepoCommand = isRepoCommand(value)
  const mode =
    hasRepoCommand || forceRepoMode ? CUSTOM_COMMAND_MODE_REPO : CUSTOM_COMMAND_MODE_INHERIT
  return (
    <div
      id={sectionId}
      data-settings-section={sectionId}
      data-settings-row=""
      className="scroll-mt-8 space-y-2 py-3"
    >
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 space-y-0.5">
          <Label htmlFor={selectId}>
            {t(
              'auto.components.settings.RepositorySourceControlAiCustomCommand.ebffc5a28c',
              'Custom command'
            )}
          </Label>
          <p className="text-[11px] text-muted-foreground">
            {t(
              'auto.components.settings.RepositorySourceControlAiCustomCommand.fbb77e122a',
              'Repo fallback for text actions that select Custom command.'
            )}
          </p>
        </div>
        <Select
          value={mode}
          onValueChange={(nextMode) => {
            if (nextMode === CUSTOM_COMMAND_MODE_REPO) {
              // Seed from draft/global command; when both are empty, retain local repo-mode intent.
              const nextValue = value ?? source.customAgentCommand
              if (isRepoCommand(nextValue)) {
                setForceRepoMode(false)
                onChange(nextValue)
                void commitValue(nextValue)
                return
              }
              dirtySectionRef.current = null
              setForceRepoMode(true)
              onChange(nextValue === '' ? undefined : nextValue)
              return
            }
            setForceRepoMode(false)
            onChange(undefined)
            void commitValue(undefined)
          }}
        >
          <SelectTrigger
            id={selectId}
            size="sm"
            className="h-auto! min-h-8 max-w-full text-left whitespace-normal w-full sm:w-fit sm:min-w-[150px] sm:max-w-[45%]"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={CUSTOM_COMMAND_MODE_INHERIT}>
              {t(
                'auto.components.settings.RepositorySourceControlAiCustomCommand.e56668c291',
                'Use global'
              )}
            </SelectItem>
            <SelectItem value={CUSTOM_COMMAND_MODE_REPO}>
              {t(
                'auto.components.settings.RepositorySourceControlAiCustomCommand.0704dd55cd',
                'Repository command'
              )}
            </SelectItem>
          </SelectContent>
        </Select>
      </div>
      <Input
        value={value ?? ''}
        onChange={(event) => {
          const nextValue = event.target.value
          // Keep repo mode while typing an empty field; blur commits the clear to inheritance.
          dirtySectionRef.current = sectionId
          setForceRepoMode(!isRepoCommand(nextValue))
          onChange(nextValue === '' ? undefined : nextValue)
        }}
        onBlur={(event) => {
          const nextValue = event.target.value
          if (!isRepoCommand(nextValue)) {
            setForceRepoMode(false)
          }
          void commitValue(nextValue === '' ? undefined : nextValue)
        }}
        placeholder={
          source.customAgentCommand ||
          t(
            'auto.components.settings.RepositorySourceControlAiCustomCommand.f9941f0caf',
            'e.g. ollama run llama3.1 {prompt}'
          )
        }
        spellCheck={false}
        className="h-8 font-mono text-xs"
      />
    </div>
  )
}
