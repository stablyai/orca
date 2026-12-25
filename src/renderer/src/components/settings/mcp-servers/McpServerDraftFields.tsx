import type { RefObject } from 'react'
import { Input } from '@/components/ui/input'
import { BotToolSecretRows } from '@/components/bots/tools/BotToolSecretRows'
import { useTranslate } from '@/i18n/use-translate'
import type { BotToolDraft } from '../../../../../shared/bots/tools/bot-tool-draft'
import { McpLaunchField } from './McpServerRows'

/** A command server's command, arguments and environment. */
export function McpCommandDraftFields({
  draft,
  onDraftChange,
  argsLine,
  onArgsLineChange,
  argsFixed,
  argsInvalid
}: {
  draft: BotToolDraft
  onDraftChange: (draft: BotToolDraft) => void
  argsLine: string
  onArgsLineChange: (argsLine: string) => void
  /** The saved arguments don't fit on one editable line. */
  argsFixed: boolean
  argsInvalid: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const argsFixedHint = t(
    'settings.mcpServers.launch.argsFixedHint',
    'These arguments contain special characters or line breaks and can’t be edited inline.'
  )
  return (
    <>
      <McpLaunchField label={t('settings.mcpServers.launch.command', 'Command')}>
        {(fieldId) => (
          <Input
            id={fieldId}
            variant="code"
            className="h-7"
            title={draft.command}
            value={draft.command}
            onChange={(event) => onDraftChange({ ...draft, command: event.target.value })}
          />
        )}
      </McpLaunchField>
      <McpLaunchField label={t('settings.mcpServers.launch.args', 'Arguments')}>
        {(fieldId) => (
          <div className="space-y-1">
            <Input
              id={fieldId}
              variant="code"
              className="h-7"
              readOnly={argsFixed}
              aria-invalid={argsInvalid}
              title={argsFixed ? argsFixedHint : argsLine}
              value={argsFixed ? draft.args.map((arg) => arg.value).join(' ') : argsLine}
              onChange={(event) => onArgsLineChange(event.target.value)}
            />
            {argsInvalid ? (
              <p className="text-xs text-destructive" role="alert">
                {t(
                  'settings.mcpServers.launch.argsInvalid',
                  'Check for unclosed quotes or unsupported shell operators.'
                )}
              </p>
            ) : null}
            {argsFixed ? <p className="text-xs text-muted-foreground">{argsFixedHint}</p> : null}
          </div>
        )}
      </McpLaunchField>
      <McpLaunchField label={t('settings.mcpServers.launch.env', 'Environment')}>
        {() => (
          <BotToolSecretRows
            kind="variable"
            dense
            locked
            rows={draft.env}
            onChange={(env) => onDraftChange({ ...draft, env })}
          />
        )}
      </McpLaunchField>
    </>
  )
}

/** An HTTP server's URL and headers. */
export function McpConnectionDraftFields({
  draft,
  onDraftChange,
  headersRef
}: {
  draft: BotToolDraft
  onDraftChange: (draft: BotToolDraft) => void
  headersRef: RefObject<HTMLDivElement | null>
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <McpLaunchField label={t('settings.mcpServers.connection.url', 'URL')}>
        {(fieldId) => (
          <Input
            id={fieldId}
            variant="code"
            className="h-7"
            title={draft.url}
            value={draft.url}
            onChange={(event) => onDraftChange({ ...draft, url: event.target.value })}
          />
        )}
      </McpLaunchField>
      <McpLaunchField label={t('settings.mcpServers.connection.headers', 'Headers')}>
        {() => (
          <div ref={headersRef}>
            <BotToolSecretRows
              kind="header"
              dense
              locked
              rows={draft.headers}
              onChange={(headers) => onDraftChange({ ...draft, headers })}
            />
          </div>
        )}
      </McpLaunchField>
    </>
  )
}
