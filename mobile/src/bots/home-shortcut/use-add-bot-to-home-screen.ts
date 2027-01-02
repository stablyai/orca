import type { AddBotToHomeScreen } from './add-bot-to-home-screen-contract'

// Bot settings render only in the shell page, whose sibling asks the shell.
export function useAddBotToHomeScreen(_hostKey: string): AddBotToHomeScreen | null {
  return null
}
