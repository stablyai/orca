import { useMemo } from 'react'
import { Image } from 'react-native'
import { modSvgFrame, modSvgMarkup, type ModSvgNode } from './mobile-mod-svg'

/** An image never runs the markup's scripts or loads what it links. */
export function MobileModSvg({ node }: { node: ModSvgNode }): React.JSX.Element {
  const frame = useMemo(() => modSvgFrame(node, modSvgMarkup(node)), [node])
  return (
    <Image
      source={{ uri: node.src }}
      accessibilityLabel={node.alt}
      resizeMode="contain"
      style={frame}
    />
  )
}
