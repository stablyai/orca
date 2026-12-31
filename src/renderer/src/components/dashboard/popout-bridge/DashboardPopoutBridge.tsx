import { useEffect } from 'react'
import { notifyTerminalInputNotSent } from '@/components/terminal-pane/input/terminal-input-not-sent-notice'
import { useDashboardPopoutBridge } from './useDashboardPopoutBridge'

export default function DashboardPopoutBridge(): null {
  useDashboardPopoutBridge(true)
  useEffect(() => window.api.pty?.onLostPreviewInput?.(notifyTerminalInputNotSent), [])
  return null
}
