import { McpAppContextControl } from './McpAppContextControl'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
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
} from '../media/visuals/native-chat-visual-owner'
import { observeTranscriptVisibility } from '../media/images/native-chat-image-visibility'
import { useNativeChatPaneVisible } from '../pane/ownership/native-chat-pane-lifetime'
import { MCP_APP_RESERVED_HEIGHT, NativeChatMcpAppFrame } from './NativeChatMcpAppFrame'
import { captureMcpAppPairing } from './mcp-app-pairing'
import { McpAppHostUpgradeRequired, readMcpAppDocument, type McpAppRow } from './mcp-app-requests'

let appVersion: Promise<string> | null = null
function readAppVersion(): Promise<string> {
  appVersion ??= Promise.resolve(window.api?.updater?.getVersion?.())
    .then((version) => (typeof version === 'string' && version.trim() ? version.trim() : 'unknown'))
    .catch(() => 'unknown')
  return appVersion
}

type Loaded = { snapshot: McpAppSnapshot; appVersion: string } | 'unavailable' | 'upgrade' | null

/** Mount near the viewport, then keep the frame mounted so the app's state survives scrolling away. */
function NativeChatMcpApp({
  owner,
  app,
  disabled,
  collapsed
}: {
  disabled: boolean
  collapsed: boolean
  owner: NativeChatVisualOwner
  app: NativeChatMcpAppRef
}): React.JSX.Element {
  const t = useTranslate()
  const [expanded, setExpanded] = useState(!disabled && !collapsed)
  const boxRef = useRef<HTMLDivElement | null>(null)
  const [near, setNear] = useState(false)
  const [loaded, setLoaded] = useState<Loaded>(null)
  const [contextRevision, setContextRevision] = useState(0)
  const [opened, setOpened] = useState(0)
  const isVisible = useNativeChatPaneVisible()
  // A failed read is tried again when the chat shows again, as well as from its button.
  if (!isVisible && typeof loaded === 'string') {
    setLoaded(null)
  }
  const [pairing] = useState(() => captureMcpAppPairing(owner.target))
  const row = useMemo<McpAppRow>(
    () => ({
      target: owner.target,
      pairing,
      sessionId: owner.sessionId,
      itemId: app.itemId,
      legacyRow: app.legacyRow,
      tabId: owner.tabId
    }),
    [app.itemId, app.legacyRow, owner.tabId, owner.sessionId, owner.target, pairing]
  )

  useEffect(() => {
    const element = boxRef.current
    if (!expanded || !element || near) {
      return
    }
    return observeTranscriptVisibility(element, (visible) => {
      if (visible) {
        setNear(true)
      }
    })
  }, [near, expanded])

  useEffect(() => {
    if (!expanded || !near || !isVisible || loaded) {
      return
    }
    let current = true
    void Promise.all([readMcpAppDocument(row), readAppVersion()]).then(
      ([snapshot, version]) => {
        if (current) {
          setLoaded(snapshot ? { snapshot, appVersion: version } : 'unavailable')
        }
      },
      (error: unknown) => {
        if (current) {
          setLoaded(error instanceof McpAppHostUpgradeRequired ? 'upgrade' : 'unavailable')
        }
      }
    )
    return () => {
      current = false
    }
  }, [expanded, isVisible, loaded, near, row])

  const context = <McpAppContextControl key="context" row={row} revision={contextRevision} />
  if (disabled) {
    return context
  }
  if (typeof loaded === 'string') {
    return (
      <div ref={boxRef} className="mt-1">
        {context}
        <p className="flex items-center gap-2 text-xs text-chat-foreground-faint">
          {loaded === 'upgrade'
            ? t(
                'components.native-chat.mcpApp.upgradeHost',
                'Update the Orca host to open this interactive app. The tool output remains in the chat.'
              )
            : t('components.native-chat.mcpApp.unavailable', 'The {{server}} app is unavailable', {
                server: app.server
              })}
          <Button size="xs" variant="ghost" onClick={() => setLoaded(null)}>
            {t('components.native-chat.mcpApp.retry', 'Try again')}
          </Button>
        </p>
      </div>
    )
  }
  return (
    <div ref={boxRef} className="mt-1">
      {!expanded ? (
        <Button size="xs" variant="ghost" onClick={() => setExpanded(true)}>
          {t('components.native-chat.mcpApp.showNamed', 'Show {{server}} app', {
            server: app.server
          })}
        </Button>
      ) : null}
      {context}
      {/* Keep the same document across collapse. A hidden chat still retires it. */}
      <div hidden={!expanded}>
        {loaded ? (
          <NativeChatMcpAppFrame
            key={opened}
            onRetired={() => setLoaded((current) => (current === loaded ? null : current))}
            onContextChanged={() => setContextRevision((n) => n + 1)}
            onCollapse={() => setExpanded(false)}
            onReopen={() => setOpened((count) => count + 1)}
            row={row}
            app={app}
            snapshot={loaded.snapshot}
            appVersion={loaded.appVersion}
            themeScope={boxRef}
          />
        ) : expanded ? (
          <div
            role="status"
            aria-label={t('components.native-chat.mcpApp.loading', 'Loading the {{server}} app', {
              server: app.server
            })}
            className="w-full rounded-md bg-muted/30"
            style={{ height: MCP_APP_RESERVED_HEIGHT }}
          />
        ) : null}
      </div>
    </div>
  )
}

/** A run's apps show without opening it, as the images its tools returned do. */
export function NativeChatMcpApps({
  blocks
}: {
  blocks: readonly NativeChatBlock[]
}): React.JSX.Element | null {
  const mode = useAppStoreKey(
    'settings',
    (settings) => settings?.nativeChatMcpAppViews ?? 'expanded'
  )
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
        <NativeChatMcpApp
          key={JSON.stringify([
            mode,
            owner.target.kind,
            owner.target.kind === 'environment' ? owner.target.environmentId : null,
            owner.sessionId,
            owner.tabId,
            app.legacyRow,
            app.itemId
          ])}
          disabled={mode === 'disabled'}
          collapsed={mode === 'collapsed'}
          owner={owner}
          app={app}
        />
      ))}
    </>
  )
}
