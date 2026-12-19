import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'

// Sign-in belongs in the user's browser, where their accounts are.
export function openMcpSignInPage(url: string): void {
  openAppHttpLink(url, { destination: 'system' })
}
