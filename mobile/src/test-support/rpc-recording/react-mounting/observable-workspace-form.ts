import type { observableModel } from './observable-model'

const capitalized = (name: string): string => name[0].toUpperCase() + name.slice(1)

// The recorded names: `agent` is `workspaceAgent`, and the form's target is the create draft.
const recordedName = (field: string): string =>
  field === 'target' ? 'workspaceCreateDraft' : `workspace${capitalized(field)}`

/** Gives a create workspace hook its `form` and `updateForm`, recording each field on the model. */
export function observeWorkspaceForm(model: ReturnType<typeof observableModel>): void {
  const form = new Proxy<Record<string, unknown>>(
    {},
    { get: (_, field) => (typeof field === 'string' ? model[recordedName(field)] : undefined) }
  )
  const updateForm = (
    change: Record<string, unknown> | ((current: typeof form) => Record<string, unknown>)
  ): void => {
    for (const [field, value] of Object.entries(
      typeof change === 'function' ? change(form) : change
    )) {
      const record = model[`set${capitalized(recordedName(field))}`]
      if (typeof record === 'function') {
        record(value)
      }
    }
  }
  Object.assign(model, { form, updateForm })
}
