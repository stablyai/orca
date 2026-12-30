import { useSystemTextScale } from './use-system-text-scale'

// Android's largest plain size (1.3), iOS "xxxLarge" (1.35) and up: a label plus two buttons no longer fit one line of a small phone.
const LARGE_TEXT_FONT_SCALE = 1.25

export function useLargeSystemText(): boolean {
  return useSystemTextScale() > LARGE_TEXT_FONT_SCALE
}
