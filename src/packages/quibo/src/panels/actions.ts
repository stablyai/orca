import { z } from 'zod'

export const PANEL_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/i

export type PanelAction = {
  key: string
  label: string
  /** A row action gets the selected row's key; a panel action gets an empty one. */
  scope: 'row' | 'panel'
  danger?: boolean
}

// Only the script declares actions; workspace.json cannot add one.
export const panelActionsSchema = z
  .array(
    z.object({
      key: z.string().regex(PANEL_NAME_PATTERN),
      label: z.string().min(1).max(200),
      scope: z.enum(['row', 'panel']).default('row'),
      danger: z.boolean().optional()
    })
  )
  .max(12)
