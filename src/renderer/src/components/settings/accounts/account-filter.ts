import { createContext, useContext } from 'react'
import { LOWERCASE_DOTTED_I } from '#shared/palette-match/normalized-text'

export const AccountQuery = createContext('')
export const ProviderName = createContext('')

function normalize(text: string): string {
  return text.normalize('NFKC').toLowerCase().replaceAll(LOWERCASE_DOTTED_I, 'i')
}

export function useAccountFilter(provider?: string) {
  const query = useContext(AccountQuery)
  const name = useContext(ProviderName)
  const words = normalize(query).split(/\s+/)
  return {
    query,
    match: (...values: (string | null | undefined)[]) => {
      if (!query) {
        return true
      }
      const text = normalize([provider ?? name, ...values].join(' '))
      return words.every((word) => text.includes(word))
    }
  }
}
