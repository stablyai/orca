// A server page's own details: Launch (name, command, arguments and environment) for a command
// server, Connection (name, URL and headers) for an HTTP server. Edits stay unsaved until saved
// explicitly or submitted with Enter, and never get clobbered by background refreshes while dirty.
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { botToolErrorMessage } from '@/components/bots/tools/bot-tools-client'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { BOT_TOOL_NAME_PATTERN } from '../../../../../shared/bot-tools'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import {
  botToolDraftError,
  botToolDraftInput,
  draftFromServer,
  type BotToolDraft
} from '../../../../../shared/bots/tools/bot-tool-draft'
import {
  readMcpServerDetails,
  updateMcpServer,
  type McpServerDetails,
  type McpServerView
} from '@/runtime/mcp-servers/mcp-servers-client'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { formatMcpLaunchArgs, parseMcpLaunchArgs } from './mcp-server-launch-args'
import { mcpServerTitle } from './mcp-server-words'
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
  const [details, setDetails] = useState<McpServerDetails | null>(null)
  const [draft, setDraft] = useState<BotToolDraft | null>(null)
  const [argsLine, setArgsLine] = useState('')
  const [revision, setRevision] = useState(0)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const dirtyRef = useRef(false)
  const lastRevisionLoadedRef = useRef(-1)
  const headersRef = useRef<HTMLDivElement>(null)
  const handledPromptRef = useRef(0)
  const [seededHeaderId, setSeededHeaderId] = useState<string | null>(null)
  const { id } = server

  useEffect(() => {
    const explicitReload = revision !== lastRevisionLoadedRef.current
    if (!explicitReload && dirtyRef.current) {
      return
    }
    let live = true
    setLoadError(null)
    void readMcpServerDetails(target, id).then(
      (read) => {
        if (!live || (!explicitReload && dirtyRef.current)) {
          return
        }
        lastRevisionLoadedRef.current = revision
        setDetails(read)
        const next = draftFromServer(read.server)
        setDraft(next)
        setArgsLine(
          formatMcpLaunchArgs(
            next.args.map((arg) => arg.value),
            platform
          ) ?? ''
        )
        setLoadError(null)
        setLoading(false)
      },
      (error: unknown) => {
        if (!live) {
          return
        }
        setLoadError(botToolErrorMessage(error))
        setLoading(false)
      }
    )
    return () => {
      live = false
    }
  }, [target, id, platform, revision, server.detail, server.name, server.revision?.digest])

  const groupTitle =
    server.transport === 'command'
      ? t('settings.mcpServers.launch.title', 'Launch')
      : t('settings.mcpServers.connection.title', 'Connection')

  const savedSnapshot = useMemo(() => {
    if (!details) {
      return null
    }
    const savedDraft = draftFromServer(details.server)
    const savedArgs =
      savedDraft.mode === 'command'
        ? (formatMcpLaunchArgs(
            savedDraft.args.map((arg) => arg.value),
            platform
          ) ?? '')
        : ''
    return { inputJson: JSON.stringify(botToolDraftInput(savedDraft)), argsLine: savedArgs }
  }, [details, platform])

  const command = draft?.mode === 'command'
  const args = useMemo(
    () => (draft && command ? parseMcpLaunchArgs(argsLine, platform) : []),
    [argsLine, command, draft, platform]
  )
  const argsFixed = Boolean(
    draft &&
    command &&
    formatMcpLaunchArgs(
      draft.args.map((arg) => arg.value),
      platform
    ) === null
  )
  const argsInvalid = Boolean(draft && command && !argsFixed && args === null)
  const nextDraft = useMemo(() => {
    if (!draft) {
      return null
    }
    if (command && args && !argsFixed) {
      return { ...draft, args: args.map((value, index) => ({ id: String(index), value })) }
    }
    return draft
  }, [args, argsFixed, command, draft])

  const dirty = useMemo(() => {
    if (readOnly || !draft || !nextDraft || !savedSnapshot) {
      return false
    }
    if (command && !argsFixed && argsLine !== savedSnapshot.argsLine) {
      return true
    }
    return JSON.stringify(botToolDraftInput(nextDraft)) !== savedSnapshot.inputJson
  }, [argsFixed, argsLine, command, draft, nextDraft, readOnly, savedSnapshot])
  useEffect(() => {
    dirtyRef.current = dirty
  }, [dirty])
  useEffect(() => {
    if (
      !promptHeaderCount ||
      promptHeaderCount === handledPromptRef.current ||
      !draft ||
      command ||
      readOnly
    ) {
      return
    }
    if (draft.headers.length === 0) {
      // Seed a blank header and handle the prompt on the next run, once its input exists.
      const rowId = createBrowserUuid()
      setSeededHeaderId(rowId)
      setDraft({ ...draft, headers: [{ id: rowId, key: '', value: '' }] })
      return
    }
    handledPromptRef.current = promptHeaderCount
    const raf = requestAnimationFrame(() => {
      headersRef.current?.scrollIntoView({ block: 'nearest' })
      const inputs = headersRef.current?.querySelectorAll<HTMLInputElement>('input')
      const target = inputs ? Array.from(inputs).find((input) => !input.value) : undefined
      ;(target ?? inputs?.[0])?.focus()
    })
    return () => cancelAnimationFrame(raf)
  }, [command, draft, promptHeaderCount, readOnly])

  if (!details || !draft || !nextDraft || !savedSnapshot) {
    return (
      <McpServerLaunchPlaceholder
        title={groupTitle}
        loading={loading}
        loadError={loadError}
        onRetry={() => setRevision((value) => value + 1)}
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

  const discard = (): void => {
    const restored = draftFromServer(details.server)
    setDraft(restored)
    setArgsLine(
      formatMcpLaunchArgs(
        restored.args.map((arg) => arg.value),
        platform
      ) ?? ''
    )
  }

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
    void updateMcpServer(target, id, details.version, botToolDraftInput(nextDraft))
      .then((updated) => {
        onSaved?.(updated)
        // Read the saved details back: saved values come back masked.
        setRevision((value) => value + 1)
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
          setRevision((value) => value + 1)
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
