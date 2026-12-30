import { Collapse } from '@/components/ui/collapse'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { ExternalFileChangeBanner } from './ExternalFileChangeBanner'
import { useCustomEditorMerging } from '../plugin-editors/use-custom-editor-outside-merge'

/** The external-change banner, hidden only while a custom editor is merging the change itself. */
export function CustomEditorExternalChangeBanner({
  open = true,
  ...props
}: {
  open?: boolean
  file: OpenFile
  currentContent: string
  reloadContent: (file: OpenFile) => void
}): React.JSX.Element {
  const merging = useCustomEditorMerging(props.file.id)
  return (
    <Collapse open={open && !merging}>
      <ExternalFileChangeBanner {...props} />
    </Collapse>
  )
}
