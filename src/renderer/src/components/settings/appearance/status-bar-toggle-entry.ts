import type { StatusBarItem } from '../../../../../shared/ui-chrome/ui-chrome-types'

export type StatusBarToggleEntry = {
  id: StatusBarItem
  title: string
  description: string
  keywords: string[]
  toggleDescription: string
}
