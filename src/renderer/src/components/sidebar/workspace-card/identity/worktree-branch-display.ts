import 'react'

import '@/i18n/i18n'

export function branchDisplayName(branch: string): string {
  return branch.replace(/^refs\/heads\//, '')
}
