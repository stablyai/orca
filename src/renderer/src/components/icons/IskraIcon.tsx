import type { SVGProps } from 'react'
import { ISKRA_PATH, ISKRA_VIEW_BOX } from '../../../../shared/mcp-servers/iskra-logo'

export function IskraIcon(props: SVGProps<SVGSVGElement>): React.JSX.Element {
  return (
    <svg viewBox={ISKRA_VIEW_BOX} fill="currentColor" aria-hidden="true" {...props}>
      <path d={ISKRA_PATH} />
    </svg>
  )
}
