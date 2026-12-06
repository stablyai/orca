import type { ReactNode } from 'react'
import type { TabGroupLayoutNode } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { ResizeHandle } from './PaneSplitResizeHandle'

type PaneSplitTreeProps = {
  layout: TabGroupLayoutNode
  renderLeaf: (id: string) => ReactNode
  onRatioChange: (path: string[], ratio: number) => void
  onResizeStart: () => void
  gutter?: boolean
  avoidTabRows?: boolean
  maximizedLeafId?: string | null
}

function containsLeaf(layout: TabGroupLayoutNode, id: string): boolean {
  return layout.type === 'leaf'
    ? layout.groupId === id
    : containsLeaf(layout.first, id) || containsLeaf(layout.second, id)
}

function SplitNode({
  layout,
  path,
  renderLeaf,
  onRatioChange,
  onResizeStart,
  gutter,
  avoidTabRows,
  maximizedLeafId
}: PaneSplitTreeProps & { path: string[] }): React.JSX.Element {
  if (layout.type === 'leaf') {
    return <>{renderLeaf(layout.groupId)}</>
  }
  const horizontal = layout.direction === 'horizontal'
  const ratio = layout.ratio ?? 0.5
  const firstVisible = !maximizedLeafId || containsLeaf(layout.first, maximizedLeafId)
  const secondVisible = !maximizedLeafId || containsLeaf(layout.second, maximizedLeafId)
  return (
    <div
      className="flex flex-1 min-w-0 min-h-0 overflow-hidden"
      style={{ flexDirection: horizontal ? 'row' : 'column' }}
    >
      <div
        className="flex min-w-0 min-h-0 overflow-hidden"
        style={{
          flex: `${maximizedLeafId ? 1 : ratio} 1 0%`,
          display: firstVisible ? undefined : 'none'
        }}
      >
        <SplitNode
          layout={layout.first}
          path={[...path, 'first']}
          renderLeaf={renderLeaf}
          onRatioChange={onRatioChange}
          onResizeStart={onResizeStart}
          gutter={gutter}
          avoidTabRows={avoidTabRows}
          maximizedLeafId={maximizedLeafId}
        />
      </div>
      {!maximizedLeafId ? (
        <ResizeHandle
          direction={layout.direction}
          gutter={gutter}
          avoidTabRows={horizontal && avoidTabRows}
          layoutKey={layout.second}
          onResizeStart={onResizeStart}
          onRatioChange={(nextRatio) => onRatioChange(path, nextRatio)}
        />
      ) : null}
      <div
        className="flex min-w-0 min-h-0 overflow-hidden"
        style={{
          flex: `${maximizedLeafId ? 1 : 1 - ratio} 1 0%`,
          display: secondVisible ? undefined : 'none'
        }}
      >
        <SplitNode
          layout={layout.second}
          path={[...path, 'second']}
          renderLeaf={renderLeaf}
          onRatioChange={onRatioChange}
          onResizeStart={onResizeStart}
          gutter={gutter}
          avoidTabRows={avoidTabRows}
          maximizedLeafId={maximizedLeafId}
        />
      </div>
    </div>
  )
}

/** The host supplies a sized flex container and owns the outer seams. */
export function PaneSplitTree(props: PaneSplitTreeProps): React.JSX.Element {
  return <SplitNode {...props} path={[]} />
}
