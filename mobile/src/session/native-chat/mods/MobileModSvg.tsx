import { Component, useMemo, type ReactNode } from 'react'
import { Text, View } from 'react-native'
import { parse, SvgAst, type JsxAST, type XmlAST } from 'react-native-svg'
import { modSvgFrame, modSvgMarkup, type ModSvgNode } from './mobile-mod-svg'

/** SECURITY: plugin markup is untrusted, and a picture's address would be fetched from the phone. */
function withoutRemotePictures(element: XmlAST): XmlAST {
  element.children = element.children.flatMap<XmlAST | string>((child) => {
    if (typeof child === 'string') {
      return [child]
    }
    const href = child.props.href ?? child.props.xlinkHref
    const picture = child.tag === 'image' || child.tag === 'feImage'
    return picture && !(typeof href === 'string' && /^data:image\//i.test(href))
      ? []
      : [withoutRemotePictures(child)]
  })
  return element
}

function readSvg(markup: string | null): JsxAST | null {
  try {
    return markup === null ? null : parse(markup, withoutRemotePictures)
  } catch {
    return null
  }
}

/** react-native-svg throws while drawing some markup a browser forgives. */
class SvgFaultBoundary extends Component<
  { fallback: ReactNode; children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false }

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true }
  }

  override render(): ReactNode {
    return this.state.failed ? this.props.fallback : this.props.children
  }
}

export function MobileModSvg({ node }: { node: ModSvgNode }): React.JSX.Element {
  const markup = useMemo(() => modSvgMarkup(node), [node])
  const ast = useMemo(() => readSvg(markup), [markup])
  const words = node.alt ? <Text>{node.alt}</Text> : null
  return ast === null ? (
    <View>{words}</View>
  ) : (
    <View
      accessible={node.alt !== ''}
      accessibilityRole="image"
      accessibilityLabel={node.alt}
      style={modSvgFrame(node, markup)}
    >
      <SvgFaultBoundary key={node.src} fallback={words}>
        <SvgAst ast={ast} override={{ width: '100%', height: '100%' }} />
      </SvgFaultBoundary>
    </View>
  )
}
