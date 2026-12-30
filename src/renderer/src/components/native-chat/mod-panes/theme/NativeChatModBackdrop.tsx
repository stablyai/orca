import { useTranslate } from '@/i18n/use-translate'
import { useMemo } from 'react'
import DOMPurify from 'dompurify'
import { INERT_HTML_FRAME_HEAD } from '@/lib/inert-html-frame-head'
import { usePrefersReducedMotion } from '@/hooks/theme/usePrefersReducedMotion'
import { readModPaneTree } from '#shared/agent-session/mod-panes/tree/mod-pane-tree'
import type { ModPaneNode } from '#shared/agent-session/mod-panes/tree/mod-pane-tree-model'
import type { ModSiteStore } from '../mod-site-store'
import type { ModThemeLook } from './mod-theme-look'
import { useModThemePart } from './use-native-chat-mod-theme'

type Picture = Extract<ModPaneNode, { kind: 'svg' }>

function pictureOf(node: ModPaneNode | null): Picture | null {
  if (node?.kind === 'box') {
    return node.children.map(pictureOf).find((picture) => picture !== null) ?? null
  }
  return node?.kind === 'svg' ? node : null
}

const STILL = '*{animation:none!important;transition:none!important}'
const MOVING_TAGS = ['animate', 'animateMotion', 'animateTransform', 'set']

/** A frame without scripts, network or Orca's origin, where the scene's own CSS moves it. */
function sceneDocument(source: string, mode: string, still: boolean): string {
  const svg = DOMPurify.sanitize(source, {
    USE_PROFILES: { svg: true, svgFilters: true },
    ADD_TAGS: ['style'],
    FORBID_TAGS: still ? ['a', ...MOVING_TAGS] : ['a'],
    FORCE_BODY: true
  })
  return `${INERT_HTML_FRAME_HEAD}<style>:root{color-scheme:${mode}}html,body{margin:0;height:100%;background:transparent;overflow:hidden}svg{display:block}body>svg{width:100%;height:100%}</style>${svg}${still ? `<style>${STILL}</style>` : ''}`
}

function ModScene({
  store,
  mode
}: {
  store: ModSiteStore
  mode: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const tree = useModThemePart(store, 'backdrop')?.tree
  const still = usePrefersReducedMotion()
  const picture = useMemo(() => pictureOf(readModPaneTree(tree)), [tree])
  const source = picture?.interactive ?? null
  const srcDoc = useMemo(
    () => (source === null ? null : sceneDocument(source, mode, still)),
    [mode, source, still]
  )
  if (srcDoc !== null) {
    return (
      <iframe
        aria-hidden
        title={t('auto.components.settings.TerminalWindowSection.cc1b2ffeb2', 'Background')}
        // SECURITY: never add allow-same-origin or allow-scripts; plugin markup is untrusted.
        sandbox=""
        referrerPolicy="no-referrer"
        tabIndex={-1}
        srcDoc={srcDoc}
        className="pointer-events-none absolute inset-0 size-full border-0 bg-transparent"
        // A frame whose color-scheme differs from its document's paints an opaque canvas.
        style={{ colorScheme: mode }}
      />
    )
  }
  return picture ? (
    <img
      src={picture.src}
      alt=""
      draggable={false}
      className="absolute inset-0 size-full object-cover"
    />
  ) : null
}

/** What a theme puts behind the whole chat, under a veil that keeps its words readable. */
export function NativeChatModBackdrop({
  look,
  store
}: {
  look: ModThemeLook
  store: ModSiteStore
}): React.JSX.Element | null {
  const { ground, hasScene, veil, mode } = look
  return ground === null && !hasScene ? null : (
    <div
      aria-hidden
      data-native-chat-mod-backdrop=""
      className="pointer-events-none absolute inset-0 -z-10 overflow-hidden"
    >
      {hasScene ? (
        <ModScene store={store} mode={mode} />
      ) : (
        <div className="absolute inset-0" style={ground ?? undefined} />
      )}
      {veil ? (
        <div
          className="absolute inset-0"
          style={{
            backgroundColor: veil.background,
            backdropFilter: veil.blur > 0 ? `blur(${veil.blur}px)` : undefined
          }}
        />
      ) : null}
    </div>
  )
}
