import { statSync } from 'node:fs'
import { workflowOperationTemplatePorts } from './workflow-operation-host'

export function hostWorkflowOperationTemplatePorts() {
  return workflowOperationTemplatePorts(undefined, (path) => {
    try {
      const installed = statSync(path)
      return installed.isFile() && (installed.mode & 0o111) !== 0
    } catch {
      return false
    }
  })
}
