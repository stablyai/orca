import { createContext, useContext, type ReactNode } from 'react'
import { Image, Pressable, ScrollView, Text, View } from 'react-native'
import type {
  ModPaneInline,
  ModPaneNode
} from '../../../../../src/shared/agent-session/mod-panes/tree/mod-pane-tree-model'
import { LoadingSpinner } from '../../../components/feedback/LoadingSpinner'
import { MobileMarkdownBotCardContext } from '../../../components/markdown/blocks/mobile-markdown-bot-card-context'
import { MarkdownLinkHandlerContext } from '../../../components/markdown/links/markdown-link-handler'
import { MobileMarkdownLinksContext } from '../../../components/markdown/links/mobile-markdown-links-context'
import { MobileMarkdown } from '../../../components/markdown/MobileMarkdown'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { feedback, pressedStyle } from '../../../theme/mobile-theme'
import { useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { MobileModInput, MobileModSelect } from './MobileModFields'
import { MobileModSvg } from './MobileModSvg'
import type { MobileModAct } from './mobile-mod-site-store'
import { stylesSheet } from './mobile-mod-styles'
import {
  MOD_CELL_HEIGHT,
  MOD_CELL_WIDTH,
  modBoxStyle,
  modFlowOf,
  modTextLines,
  modTextStyle,
  type ModFlow
} from './mobile-mod-tree-style'

/** The app's own drawing of a chat site, for the tree's `engine` node. */
export const MobileModEngineContext = createContext<ReactNode>(null)

/** Inside a `mono` box, as CSS would hand its font down. */
const ModMonoContext = createContext(false)

/** Inside a box laid over others, where a notice would cover what is drawn. */
const ModPlacedContext = createContext(false)

type Surface = { paneId: string; act: MobileModAct }
type NodeProps<K extends ModPaneNode['kind']> = Surface & {
  node: Extract<ModPaneNode, { kind: K }>
  flow: ModFlow
  /** The parent stretches its children, so a control keeps its own width only by opting out. */
  stretched: boolean
}

function ModInlines({ inlines }: { inlines: ModPaneInline[] }): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const openLink = useContext(MarkdownLinkHandlerContext)
  return (
    <>
      {inlines.map((inline) => {
        if (inline.kind === 'string') {
          return <Text key={inline.id}>{inline.text}</Text>
        }
        const children = <ModInlines inlines={inline.children} />
        if (inline.kind === 'text') {
          return (
            <Text key={inline.id} style={modTextStyle(inline.style, colors)}>
              {children}
            </Text>
          )
        }
        const { href } = inline
        return href === null ? (
          <Text key={inline.id}>{children}</Text>
        ) : (
          <Text
            key={inline.id}
            accessibilityRole="link"
            onPress={() => openLink(href)}
            style={styles.link}
          >
            {children}
          </Text>
        )
      })}
    </>
  )
}

const CONTROLS: ReadonlySet<ModPaneNode['kind']> = new Set(['button', 'select', 'input'])

function ModBox({ node, flow, paneId, act }: NodeProps<'box'>): React.JSX.Element | null {
  const colors = useMobileColors()
  const mono = useContext(ModMonoContext) || node.layout.mono
  const placed = useContext(ModPlacedContext) || node.layout.place !== null
  // Shown only under a pointer, which a phone has none of.
  if (node.onHover) {
    return null
  }
  const { layout, children } = node
  const ownFlow = modFlowOf(layout)
  // Controls beside each other go to the next line where a desktop would squeeze them.
  const wraps = ownFlow === 'row' && children.filter((child) => CONTROLS.has(child.kind)).length > 1
  const box = (
    <View style={modBoxStyle(layout, { flow, wraps, colors })}>
      <ModMonoContext value={mono}>
        <ModPlacedContext value={placed}>
          <ModNodes
            nodes={children}
            flow={ownFlow}
            stretched={
              ownFlow === 'column' &&
              (layout.alignItems === null || layout.alignItems === 'stretch')
            }
            {...{ paneId, act }}
          />
        </ModPlacedContext>
      </ModMonoContext>
    </View>
  )
  return layout.scrollsX ? (
    <ScrollView horizontal nestedScrollEnabled style={{ flexGrow: 0, maxWidth: '100%' }}>
      {box}
    </ScrollView>
  ) : (
    box
  )
}

function ModButton({ node, stretched, paneId, act }: NodeProps<'button'>): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const mono = useContext(ModMonoContext)
  const { press, variant, dim, card } = node
  const quiet = dim || variant === 'plain' || variant === 'dismiss'
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: press === null }}
      disabled={press === null}
      onPress={() => {
        if (press) {
          void act({ action: 'press', ...press })
        }
      }}
      style={({ pressed }) => [
        styles.button,
        quiet
          ? styles.plain
          : variant === 'primary'
            ? styles.primary
            : variant === 'secondary'
              ? styles.secondary
              : styles.outline,
        card && styles.card,
        stretched && { alignSelf: 'flex-start' },
        press === null && { opacity: feedback.disabledOpacity },
        pressed && pressedStyle
      ]}
    >
      {card ? (
        <ModNodes nodes={card} flow="row" stretched={false} {...{ paneId, act }} />
      ) : (
        <Text
          numberOfLines={1}
          style={[
            styles.buttonLabel,
            mono && styles.mono,
            variant === 'primary' && !quiet && styles.primaryLabel,
            dim && styles.faint
          ]}
        >
          <ModInlines inlines={node.label} />
        </Text>
      )}
    </Pressable>
  )
}

function ModProgress({
  node,
  inRow
}: {
  node: NodeProps<'progress'>['node']
  inRow: boolean
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const { label, fraction } = node
  const percent = fraction === null ? null : Math.round(fraction * 100)
  const words = node.valueText ?? `${percent}%`
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      accessibilityValue={percent === null ? undefined : { min: 0, max: 100, now: percent }}
      style={[styles.progress, inRow && styles.inRow]}
    >
      <View style={styles.progressLine}>
        <Text style={styles.progressLabel} numberOfLines={1}>
          {label}
        </Text>
        {fraction === null ? (
          <LoadingSpinner size={12} color={colors.textMuted} />
        ) : (
          <Text style={styles.progressValue}>{words}</Text>
        )}
      </View>
      {fraction === null ? null : (
        <View style={styles.track}>
          <View style={[styles.fill, { width: `${fraction * 100}%` }]} />
        </View>
      )}
    </View>
  )
}

const drawsNoPicture = (): null => null

/** Plugin text: web links only, never a file, an item or a card the chat's own replies may use. */
function ModMarkdown({ node }: { node: NodeProps<'markdown'>['node'] }): React.JSX.Element {
  return (
    <View style={{ minWidth: 0, flexShrink: 1, opacity: node.dim ? feedback.pressedOpacity : 1 }}>
      <MobileMarkdownLinksContext.Provider value={null}>
        <MobileMarkdownBotCardContext.Provider value={null}>
          <MobileMarkdown content={node.text} renderImage={drawsNoPicture} />
        </MobileMarkdownBotCardContext.Provider>
      </MobileMarkdownLinksContext.Provider>
    </View>
  )
}

function ModUnsupported(): React.JSX.Element | null {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const placed = useContext(ModPlacedContext)
  return placed ? null : (
    <View style={styles.unsupported}>
      <Text style={styles.unsupportedText}>
        {t('chat.modPanes.openOnDesktop', 'Open on desktop to see this part')}
      </Text>
    </View>
  )
}

function ModNode({
  node,
  flow,
  stretched,
  paneId,
  act
}: Surface & { node: ModPaneNode; flow: ModFlow; stretched: boolean }): React.JSX.Element | null {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const engine = useContext(MobileModEngineContext)
  const mono = useContext(ModMonoContext)
  const inRow = flow === 'row'
  switch (node.kind) {
    case 'box':
      return <ModBox {...{ node, flow, stretched, paneId, act }} />
    case 'text':
      return (
        <Text
          numberOfLines={modTextLines(node.style)}
          style={[
            styles.text,
            mono && styles.mono,
            inRow && { flexShrink: 1 },
            modTextStyle(node.style, colors)
          ]}
        >
          <ModInlines inlines={node.children} />
        </Text>
      )
    case 'button':
      return <ModButton {...{ node, flow, stretched, paneId, act }} />
    case 'markdown':
      return <ModMarkdown node={node} />
    case 'input':
      return <MobileModInput {...{ node, inRow, paneId, act }} />
    case 'select':
      return <MobileModSelect {...{ node, inRow, paneId, act }} />
    case 'progress':
      return <ModProgress node={node} inRow={inRow} />
    case 'code':
      return (
        <View style={styles.code}>
          <Text selectable style={styles.codeText}>
            {node.source}
          </Text>
        </View>
      )
    case 'svg':
      return <MobileModSvg node={node} />
    case 'image':
      return (
        <Image
          source={{ uri: node.src }}
          accessibilityLabel={node.alt}
          resizeMode="contain"
          style={{
            width: node.columns * MOD_CELL_WIDTH,
            height: node.rows * MOD_CELL_HEIGHT,
            maxWidth: '100%'
          }}
        />
      )
    case 'engine':
      return (
        <View style={inRow ? { flexGrow: 1, flexShrink: 1, minWidth: 0 } : null}>{engine}</View>
      )
    case 'client':
    case 'unsupported':
      return <ModUnsupported />
  }
  // A kind newer than this phone.
  return <ModUnsupported />
}

function ModNodes({
  nodes,
  ...parent
}: Surface & { nodes: ModPaneNode[]; flow: ModFlow; stretched: boolean }): React.JSX.Element {
  return (
    <>
      {nodes.map((node) => (
        // A keyed field keeps the person's typing across redraws.
        <ModNode key={node.id} node={node} {...parent} />
      ))}
    </>
  )
}

/** One drawing, from the tree `readModSiteTree` or `readModPaneTree` checked. */
export function MobileModTree({
  tree,
  paneId,
  act
}: Surface & { tree: ModPaneNode }): React.JSX.Element {
  return <ModNode key={tree.id} node={tree} flow="column" stretched {...{ paneId, act }} />
}
