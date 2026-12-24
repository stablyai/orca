export type LinearCreateFieldIntent = {
  stateId?: string
  assigneeId?: string | null
  priority?: number
  estimate?: number | null
  dueDate?: string | null
  labelIds?: string[]
  projectId?: string | null
  templateApplied?: boolean
}

export function linearCreateTemplateApplied(params: {
  templateId?: string
  useDefaultTemplate?: boolean
}): boolean {
  return params.templateId !== undefined || params.useDefaultTemplate !== false
}
