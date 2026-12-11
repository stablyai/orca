import { createElement } from 'react'
import type { LucideProps } from 'lucide-react'
import { OrcaLogoMark } from '@/components/icons/OrcaLogoMark'
import { cn } from '@/lib/class-names'

export function OrcaLogoSettingsIcon({ className }: LucideProps): React.JSX.Element {
  return createElement(OrcaLogoMark, {
    className: cn('shrink-0', className)
  })
}
