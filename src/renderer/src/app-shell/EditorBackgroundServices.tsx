import { useEditorExternalWatch } from '../hooks/useEditorExternalWatch'
import { useClosedEditorTabCleanup } from '../components/editor/model-lifetime/retention/useClosedEditorTabCleanup'

/** Hosts editor file watching and closed-tab model retention off the initial boot graph. */
export default function EditorBackgroundServices(): null {
  useEditorExternalWatch()
  useClosedEditorTabCleanup()
  return null
}
