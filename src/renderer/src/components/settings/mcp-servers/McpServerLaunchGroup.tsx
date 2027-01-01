// A server page's own details: Launch (name, command, arguments and environment) for a command
// server, Connection (name, URL and headers) for an HTTP server. Edits stay unsaved until saved
// explicitly or submitted with Enter, and never get clobbered by background refreshes while dirty.
import React, { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { botToolErrorMessage } from '@/components/bots/tools/bot-tools-client'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { BOT_TOOL_NAME_PATTERN } from '#shared/bot-tools'
import { botToolDraftError, botToolDraftInput } from '#shared/bots/tools/bot-tool-draft'
import { updateMcpServer, type McpServerView } from '@/runtime/mcp-servers/mcp-servers-client'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { mcpServerTitle } from './mcp-server-words'
import { useMcpHeaderPrompt } from './use-mcp-header-prompt'
import { useMcpServerDraft } from './use-mcp-server-draft'
import { showMcpServerChangeToast } from './mcp-server-change-toast'
import { McpLaunchField } from './McpServerRows'
import { McpCommandDraftFields, McpConnectionDraftFields } from './McpServerDraftFields'
import { McpServerLaunchPlaceholder } from './McpServerLaunchPlaceholder'
import { McpServerSharedProcessDisclosure } from './McpServerSharedProcessDisclosure'

export function McpServerLaunchGroup({
  target,
  server,
  platform,
  readOnly,
  promptHeaderCount = 0,
  onSaved
}: {
  target: RuntimeClientTarget
  server: McpServerView
  platform: NodeJS.Platform
  /** A plugin's server: its details are the plugin's. */
  readOnly: boolean
  /** Incremented when the user clicks Enter key to jump straight to Headers. */
  promptHeaderCount?: number
  /** Called after a successful save (e.g. so the page can update its title after a rename). */
  onSaved?: (updated: McpServerView) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [saving, setSaving] = useState(false)
  const {
    details,
    draft,
    nextDraft,
    setDraft,
    argsLine,
    setArgsLine,
    argsFixed,
    argsInvalid,
    dirty,
    loading,
    loadError,
    reload,
    discard
  } = useMcpServerDraft({ target, server, platform, readOnly })
  const command = draft?.mode === 'command'
  const { headersRef, seededHeaderId } = useMcpHeaderPrompt({
    promptHeaderCount,
    draft,
    setDraft,
    readOnly
  })

  const groupTitle =
    server.transport === 'command'
      ? t('settings.mcpServers.launch.title', 'Launch')
      : t('settings.mcpServers.connection.title', 'Connection')

  if (!details || !draft || !nextDraft) {
    return (
      <McpServerLaunchPlaceholder
        title={groupTitle}
        loading={loading}
        loadError={loadError}
        onRetry={reload}
      />
    )
  }

  const seededRow = !command && draft.headers.length === 1 ? draft.headers[0] : undefined
  const untouchedSeededHeader =
    seededRow?.id === seededHeaderId &&
    !seededRow.key &&
    !seededRow.value &&
    draft.name === details.server.name &&
    'url' in details.server &&
    draft.url === details.server.url
  const validationError =
    dirty && !argsInvalid && !untouchedSeededHeader
      ? botToolDraftError(nextDraft, platform, t, details)
      : null

  const canSave = !saving && !argsInvalid && !untouchedSeededHeader && !validationError
  const save = (): void => {
    if (readOnly || !dirty || !canSave) {
      return
    }
    const invalid = botToolDraftError(nextDraft, platform, t, details)
    if (invalid) {
      toast.error(invalid)
      return
    }
    setSaving(true)
    void updateMcpServer(target, server.id, details.version, botToolDraftInput(nextDraft))
      .then((updated) => {
        onSaved?.(updated)
        // Read the saved details back: saved values come back masked.
        reload()
        return showMcpServerChangeToast(
          target,
          t('settings.mcpServers.toast.saved', '{{name}} saved', {
            name: mcpServerTitle(updated.name)
          })
        )
      })
      .catch((error: unknown) => {
        const stale = error instanceof RuntimeRpcCallError && error.code === 'mcp_server_stale'
        if (stale) {
          reload()
        }
        toast.error(
          stale
            ? t(
                'settings.mcpServers.stale',
                'This server changed elsewhere. Showing it as it is now.'
              )
            : botToolErrorMessage(error)
        )
      })
      .finally(() => setSaving(false))
  }

  return (
    <SettingsGroup title={groupTitle}>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          save()
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && dirty) {
            // Settings closes on an Escape nothing has handled.
            event.preventDefault()
          }
        }}
      >
        <fieldset disabled={readOnly || saving} className="space-y-3 py-4">
          <McpLaunchField label={t('settings.mcpServers.launch.name', 'Name')}>
            {(fieldId) => (
              <Input
                id={fieldId}
                className="h-7"
                maxLength={64}
                aria-invalid={draft.name !== '' && !BOT_TOOL_NAME_PATTERN.test(draft.name)}
                value={draft.name}
                onChange={(event) => setDraft({ ...draft, name: event.target.value })}
              />
            )}
          </McpLaunchField>
          {command ? (
            <McpCommandDraftFields
              draft={draft}
              onDraftChange={setDraft}
              argsLine={argsLine}
              onArgsLineChange={setArgsLine}
              argsFixed={argsFixed}
              argsInvalid={argsInvalid}
            />
          ) : (
            <McpConnectionDraftFields
              draft={draft}
              onDraftChange={setDraft}
              headersRef={headersRef}
            />
          )}
          {validationError ? (
            <p className="text-xs text-destructive" role="alert">
              {validationError}
            </p>
          ) : null}
          {dirty && !readOnly ? (
            <div className="flex items-center justify-end gap-2 border-t border-border pt-3">
              <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={discard}>
                {t('settings.bots.tools.details.cancel', 'Cancel')}
              </Button>
              <Button type="submit" size="sm" disabled={!canSave}>
                {saving
                  ? t('settings.bots.tools.details.saving', 'Saving…')
                  : t('settings.bots.tools.details.save', 'Save changes')}
              </Button>
            </div>
          ) : null}
        </fieldset>
      </form>
      {command ? (
        <McpServerSharedProcessDisclosure target={target} server={server} readOnly={readOnly} />
      ) : null}
    </SettingsGroup>
  )
}
