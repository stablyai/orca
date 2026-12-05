import { memo, useMemo } from 'react'
import { formatToolDuration } from '../../../../../../shared/native-chat/tools/native-chat-tool-identity'
import { IpynbCellOutputs } from './IpynbCellOutputs'
import { IpynbRunPrompt } from '../cells/IpynbCellToolbar'
import { useCellRun } from '../kernel/ipynb-kernel-store'
import { parseIpynbOutput, type IpynbCell, type IpynbOutput } from '../document/ipynb-parse'

type CellRunProps = { filePath: string; cellKey: string }

export function IpynbCellRunPrompt({
  filePath,
  cellKey,
  executionCount,
  onRun
}: CellRunProps & { executionCount: number | null; onRun: () => void }): React.JSX.Element {
  const { run, queued } = useCellRun(filePath, cellKey)
  return (
    <IpynbRunPrompt
      executionCount={run && !run.committed ? run.executionCount : executionCount}
      state={run?.finishedAt === null ? 'running' : queued ? 'queued' : 'idle'}
      // Only a kernel execution has a duration worth showing, not an Orca notice.
      duration={
        run?.finishedAt && run.executionCount !== null
          ? formatToolDuration(run.finishedAt - run.startedAt)
          : null
      }
      onRun={onRun}
    />
  )
}

/** A cell's outputs: live from its run until the document takes them in, then from the document. */
// Why: every keystroke re-renders the viewer, and re-parsing each cell's saved outputs costs ms.
export const IpynbCellRunOutputs = memo(function IpynbCellRunOutputs({
  filePath,
  cellKey,
  cell,
  hiddenOutputs
}: CellRunProps & {
  cell: IpynbCell
  hiddenOutputs: ReadonlySet<IpynbOutput> | null
}): React.JSX.Element | null {
  const { run } = useCellRun(filePath, cellKey)
  const live = useMemo(
    () =>
      run && !run.committed
        ? {
            ...cell,
            executionCount: run.executionCount,
            outputs: run.outputs
              .map(parseIpynbOutput)
              .filter((output): output is IpynbOutput => output !== null)
          }
        : null,
    [cell, run]
  )
  // Live runs are bounded by the kernel output budget; the draw budget covers saved outputs.
  return <IpynbCellOutputs cell={live ?? cell} hiddenOutputs={live ? null : hiddenOutputs} />
})
