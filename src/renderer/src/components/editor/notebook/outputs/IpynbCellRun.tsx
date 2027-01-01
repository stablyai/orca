import { memo, useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { formatToolDuration } from '#shared/native-chat/tools/native-chat-tool-identity'
import { IpynbCellOutputs } from './IpynbCellOutputs'
import { IpynbRunPrompt } from '../cells/IpynbCellToolbar'
import { withPendingDisplays } from '@/lib/editor/notebook/ipynb-display-updates'
import { useCellRun } from '@/lib/editor/notebook/ipynb-kernel-store'
import {
  parseIpynbOutput,
  type IpynbCell,
  type IpynbOutput
} from '@/lib/editor/notebook/ipynb-parse'

/** `filePath` is null for a notebook that cannot have a kernel session. */
type CellRunProps = { filePath: string | null; cellKey: string }

export function IpynbCellRunPrompt({
  filePath,
  cellKey,
  executionCount,
  onRun
}: CellRunProps & { executionCount: number | null; onRun: () => void }): React.JSX.Element {
  const t = useTranslate()
  const { run, queued } = useCellRun(filePath, cellKey)
  return (
    <IpynbRunPrompt
      executionCount={run && !run.committed && !run.displays ? run.executionCount : executionCount}
      state={run?.finishedAt === null ? 'running' : queued ? 'queued' : 'idle'}
      // Only a kernel execution has a duration worth showing, not an Orca notice.
      duration={
        run?.finishedAt && run.executionCount !== null
          ? formatToolDuration(run.finishedAt - run.startedAt, t)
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
  outputsHidden
}: CellRunProps & { cell: IpynbCell; outputsHidden: boolean }): React.JSX.Element | null {
  const t = useTranslate()
  const { run } = useCellRun(filePath, cellKey)
  const live = useMemo(
    () =>
      !run || run.committed
        ? null
        : run.displays
          ? withPendingDisplays(cell, run)
          : {
              ...cell,
              executionCount: run.executionCount,
              outputs: run.outputs
                .map(parseIpynbOutput)
                .filter((output): output is IpynbOutput => output !== null)
            },
    [cell, run]
  )
  if (outputsHidden && (!live || run?.displays)) {
    return (
      <div className="px-3 pt-2 text-xs text-muted-foreground">
        {t(
          'auto.components.editor.IpynbViewer.outputNotDrawn',
          "Output not shown: this notebook has too much output to draw. It's kept in the file."
        )}
      </div>
    )
  }
  return <IpynbCellOutputs cell={live ?? cell} />
})
