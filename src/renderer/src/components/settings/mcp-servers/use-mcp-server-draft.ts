import { useEffect, useMemo, useRef, useState } from 'react'
import { botToolErrorMessage } from '@/components/bots/tools/bot-tools-client'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import {
  botToolDraftInput,
  draftFromServer,
  type BotToolDraft
} from '#shared/bots/tools/bot-tool-draft'
import {
  readMcpServerDetails,
  type McpServerDetails,
  type McpServerView
} from '@/runtime/mcp-servers/mcp-servers-client'
import { formatMcpLaunchArgs, parseMcpLaunchArgs } from './mcp-server-launch-args'

type McpServerDraftState = {
  details: McpServerDetails | null
  draft: BotToolDraft | null
  /** The draft with the arguments as typed in the arguments line. */
  nextDraft: BotToolDraft | null
  setDraft: (draft: BotToolDraft) => void
  argsLine: string
  setArgsLine: (line: string) => void
  /** The saved arguments cannot be written as one line, so the line is not editable. */
  argsFixed: boolean
  argsInvalid: boolean
  dirty: boolean
  loading: boolean
  loadError: string | null
  /** Reads the server again and drops unsaved edits. */
  reload: () => void
  discard: () => void
}

function draftArgsLine(draft: BotToolDraft, platform: NodeJS.Platform): string | null {
  return formatMcpLaunchArgs(
    draft.args.map((arg) => arg.value),
    platform
  )
}

/** A server's saved details and the unsaved edits on top; background refreshes never replace edits. */
export function useMcpServerDraft({
  target,
  server,
  platform,
  readOnly
}: {
  target: RuntimeClientTarget
  server: McpServerView
  platform: NodeJS.Platform
  readOnly: boolean
}): McpServerDraftState {
  const [details, setDetails] = useState<McpServerDetails | null>(null)
  const [draft, setDraft] = useState<BotToolDraft | null>(null)
  const [argsLine, setArgsLine] = useState('')
  const [revision, setRevision] = useState(0)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const dirtyRef = useRef(false)
  const lastRevisionLoadedRef = useRef(-1)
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
        setArgsLine(draftArgsLine(next, platform) ?? '')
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

  const savedSnapshot = useMemo(() => {
    if (!details) {
      return null
    }
    const savedDraft = draftFromServer(details.server)
    const savedArgs =
      savedDraft.mode === 'command' ? (draftArgsLine(savedDraft, platform) ?? '') : ''
    return { inputJson: JSON.stringify(botToolDraftInput(savedDraft)), argsLine: savedArgs }
  }, [details, platform])

  const command = draft?.mode === 'command'
  const args = useMemo(
    () => (draft && command ? parseMcpLaunchArgs(argsLine, platform) : []),
    [argsLine, command, draft, platform]
  )
  const argsFixed = Boolean(draft && command && draftArgsLine(draft, platform) === null)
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

  const discard = (): void => {
    if (!details) {
      return
    }
    const restored = draftFromServer(details.server)
    setDraft(restored)
    setArgsLine(draftArgsLine(restored, platform) ?? '')
  }

  return {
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
    reload: () => setRevision((value) => value + 1),
    discard
  }
}
