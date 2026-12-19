import { captureMcpAppPairing } from './mcp-app-pairing'
import { McpAppRowOutcomeReview } from './McpAppOutcomeReview'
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
import {
  canRunMcpApp,
  watchMcpAppPreview
} from '../../../../../shared/native-chat/mcp-apps/mcp-app-refresh'
import {
  checkMcpAppPreview,
  McpAppHostUpgradeRequired,
  readMcpAppDocument,
  type McpAppRow
} from './mcp-app-requests'

let appVersion: Promise<string> | null = null
function readAppVersion(): Promise<string> {
  appVersion ??= Promise.resolve(window.api?.updater?.getVersion?.())
    .then((version) => (typeof version === 'string' && version.trim() ? version.trim() : 'unknown'))
    .catch(() => 'unknown')
  return appVersion
}

type Loaded = { snapshot: McpAppSnapshot; appVersion: string } | null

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
  const [read, setRead] = useState<{
    loadedRevision: string | null | undefined
    failed: boolean | 'upgrade'
    loaded: Loaded
  }>({ loadedRevision: null, failed: false, loaded: null })
  const { loadedRevision, failed, loaded } = read
  const [contextRevision, setContextRevision] = useState(0)
  const [opened, setOpened] = useState(0)
  const isVisible = useNativeChatPaneVisible()
  // A failed read is tried again when the chat shows again, as well as from its button.
  if (!isVisible && failed) {
    setRead({ ...read, failed: false, loadedRevision: null })
  }
  const [pairing] = useState(() => captureMcpAppPairing(owner.target))
  const row = useMemo<McpAppRow>(
    () => ({
      target: owner.target,
      pairing,
      sessionId: owner.sessionId,
      itemId: app.itemId,
      legacyRow: app.legacyRow,
      revision: app.revision,
      viewId: app.viewId,
      tabId: owner.tabId
    }),
    [
      app.revision,
      app.viewId,
      app.itemId,
      app.legacyRow,
      owner.tabId,
      owner.sessionId,
      owner.target,
      pairing
    ]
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
    if (
      disabled ||
      (!expanded && !loaded) ||
      !near ||
      !isVisible ||
      ((loaded || failed) && loadedRevision === row.revision)
    ) {
      return
    }
    let current = true
    void Promise.all([readMcpAppDocument(row), readAppVersion()]).then(
      ([snapshot, version]) => {
        if (current) {
          setRead({
            loadedRevision: row.revision,
            failed: !snapshot,
            loaded: snapshot ? { snapshot, appVersion: version } : loaded
          })
        }
      },
      (error: unknown) => {
        if (current) {
          setRead({
            loadedRevision: row.revision,
            failed: error instanceof McpAppHostUpgradeRequired ? 'upgrade' : true,
            loaded
          })
        }
      }
    )
    return () => {
      current = false
    }
  }, [disabled, expanded, failed, isVisible, loadedRevision, loaded, near, row])

  useEffect(() => {
    if (!disabled && isVisible && loaded?.snapshot.preview && loadedRevision === row.revision) {
      return watchMcpAppPreview(
        () => checkMcpAppPreview(row),
        (terminal) =>
          setRead((current) =>
            current === read
              ? {
                  ...read,
                  failed: false,
                  loaded: {
                    ...loaded,
                    snapshot: { ...loaded.snapshot, ...terminal, preview: false }
                  }
                }
              : current
          )
      )
    }
    return undefined
  }, [disabled, isVisible, loaded, loadedRevision, read, row])

  const controls = (
    <>
      <McpAppContextControl row={row} revision={contextRevision} />
      <McpAppRowOutcomeReview row={row} />
    </>
  )
  const runnable = loaded && loadedRevision === row.revision && canRunMcpApp(loaded.snapshot)
  const unavailable =
    loaded && loadedRevision === row.revision && !loaded.snapshot.preview && !runnable
  const preview = loadedRevision === row.revision && loaded?.snapshot.preview
  const title = loaded?.snapshot.tool?.title
  const loading = t('components.native-chat.mcpApp.loading', 'Loading the {{server}} app', {
    server: app.server
  })
  if (disabled) {
    return controls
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
      {controls}
      {failed || unavailable ? (
        <p className="flex items-center gap-2 text-xs text-chat-foreground-faint">
          {failed === 'upgrade'
            ? t(
                'components.native-chat.mcpApp.upgradeHost',
                'Update the Orca host to open this interactive app. The tool output remains in the chat.'
              )
            : t('components.native-chat.mcpApp.unavailable', 'The {{server}} app is unavailable', {
                server: app.server
              })}
          <Button
            size="xs"
            variant="ghost"
            onClick={() => {
              setRead({ loaded: null, failed: false, loadedRevision: null })
            }}
          >
            {t('components.native-chat.mcpApp.retry', 'Try again')}
          </Button>
        </p>
      ) : null}
      {/* Keep the same document across collapse. A hidden chat still retires it. */}
      <div hidden={!expanded}>
        {loaded && runnable ? (
          <NativeChatMcpAppFrame
            key={loaded.snapshot.unavailable ? `fallback-${opened}` : opened}
            onRetired={() =>
              setRead((current) =>
                current.loaded === loaded ? { ...current, loaded: null } : current
              )
            }
            onContextChanged={() => setContextRevision((n) => n + 1)}
            onCollapse={() => setExpanded(false)}
            onReopen={() => setOpened((count) => count + 1)}
            row={row}
            app={app}
            snapshot={loaded.snapshot}
            appVersion={loaded.appVersion}
            themeScope={boxRef}
          />
        ) : expanded && !failed && !unavailable ? (
          <div
            role="status"
            aria-label={preview ? undefined : loading}
            className="flex w-full flex-col items-center justify-center gap-1 rounded-md bg-muted/30 px-3"
            style={{ height: MCP_APP_RESERVED_HEIGHT }}
          >
            {preview ? (
              <>
                <bdi className="max-w-full truncate text-sm font-medium text-chat-foreground-strong">
                  {(typeof title === 'string' && title.slice(0, 160).trim()) ||
                    app.tool.slice(0, 160)}
                </bdi>
                <span className="max-w-full truncate text-xs text-chat-foreground-faint">
                  {loading}
                </span>
              </>
            ) : null}
          </div>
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
            app.itemId,
            app.viewId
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
