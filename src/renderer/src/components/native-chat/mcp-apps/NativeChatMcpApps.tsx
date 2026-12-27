import { useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import {
  isToolCallBlock,
  type NativeChatBlock
} from '../../../../../shared/native-chat/native-chat-types'
import type {
  McpAppSnapshot,
  NativeChatMcpAppRef
} from '../../../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import {
  useNativeChatVisualOwner,
  type NativeChatVisualOwner
} from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import { observeTranscriptVisibility } from '../media/images/native-chat-image-visibility'
import { useNativeChatPaneVisible } from '../pane/ownership/native-chat-pane-lifetime'
import { MCP_APP_RESERVED_HEIGHT, NativeChatMcpAppFrame } from './NativeChatMcpAppFrame'
import { readMcpAppDocument, type McpAppRow } from './mcp-app-requests'

let appVersion: Promise<string> | null = null
function readAppVersion(): Promise<string> {
  appVersion ??= Promise.resolve(window.api?.updater?.getVersion?.())
    .then((version) => (typeof version === 'string' && version.trim() ? version.trim() : 'unknown'))
    .catch(() => 'unknown')
  return appVersion
}

type Loaded = { snapshot: McpAppSnapshot; appVersion: string } | 'unavailable' | null

function appKey(app: NativeChatMcpAppRef) {
  return JSON.stringify([app.itemId, app.server, app.tool, app.resourceUri, app.version])
}

/** Mount near the viewport, then keep the frame mounted so the app's state survives scrolling away. */
function NativeChatMcpApp({
  owner,
  app
}: {
  owner: NativeChatVisualOwner
  app: NativeChatMcpAppRef
}): React.JSX.Element {
  const t = useTranslate()
  const boxRef = useRef<HTMLDivElement | null>(null)
  const [near, setNear] = useState(false)
  const [loaded, setLoaded] = useState<Loaded>(null)
  const [opened, setOpened] = useState(0)
  const isVisible = useNativeChatPaneVisible()
  // A failed read is tried again when the chat shows again, as well as from its button.
  if (!isVisible && loaded === 'unavailable') {
    setLoaded(null)
  }
  const identity = appKey(app)
  const row = useMemo<McpAppRow>(
    () => ({
      target: owner.target,
      sessionId: owner.sessionId,
      itemId: app.itemId,
      appKey: identity,
      version: app.version
    }),
    [app.itemId, app.version, identity, owner.sessionId, owner.target]
  )

  useEffect(() => {
    const element = boxRef.current
    if (!element || near) {
      return
    }
    return observeTranscriptVisibility(element, (visible) => {
      if (visible) {
        setNear(true)
      }
    })
  }, [near])

  useEffect(() => {
    if (!near || !isVisible || loaded) {
      return
    }
    let current = true
    void Promise.all([readMcpAppDocument(row), readAppVersion()]).then(
      ([snapshot, version]) => {
        if (current) {
          setLoaded(snapshot ? { snapshot, appVersion: version } : 'unavailable')
        }
      },
      () => {
        if (current) {
          setLoaded('unavailable')
        }
      }
    )
    return () => {
      current = false
    }
  }, [isVisible, loaded, near, row])

  if (loaded === 'unavailable') {
    return (
      <p className="mt-1 flex items-center gap-2 text-xs text-chat-foreground-faint">
        {t('components.native-chat.mcpApp.unavailable', 'The {{server}} app is unavailable', {
          server: app.server
        })}
        <Button size="xs" variant="ghost" onClick={() => setLoaded(null)}>
          {t('components.native-chat.mcpApp.retry', 'Try again')}
        </Button>
      </p>
    )
  }
  return (
    <div ref={boxRef} className="mt-1">
      {/* A hidden chat keeps no app running; showing it again starts the app anew. */}
      {loaded ? (
        <NativeChatMcpAppFrame
          key={opened}
          onRetired={() => setLoaded((current) => (current === loaded ? null : current))}
          onReopen={() => setOpened((count) => count + 1)}
          row={row}
          app={app}
          snapshot={loaded.snapshot}
          appVersion={loaded.appVersion}
          themeScope={boxRef}
        />
      ) : (
        <div
          role="status"
          aria-label={t('components.native-chat.mcpApp.loading', 'Loading the {{server}} app', {
            server: app.server
          })}
          className="w-full rounded-md bg-muted/30"
          style={{ height: MCP_APP_RESERVED_HEIGHT }}
        />
      )}
    </div>
  )
}

/** A run's apps show without opening it, as the images its tools returned do. */
export function NativeChatMcpApps({
  blocks
}: {
  blocks: readonly NativeChatBlock[]
}): React.JSX.Element | null {
  const owner = useNativeChatVisualOwner()
  const apps = useMemo(
    () => blocks.flatMap((block) => (isToolCallBlock(block) && block.mcpApp ? [block.mcpApp] : [])),
    [blocks]
  )
  if (!owner || apps.length === 0) {
    return null
  }
  return (
    <>
      {apps.map((app) => (
        <NativeChatMcpApp key={appKey(app)} owner={owner} app={app} />
      ))}
    </>
  )
}
