import { createContext, useContext } from 'react'

export const AccountQuery = createContext('')
export const ProviderName = createContext('')

export function normalizeAccountFilterText(text: string): string {
  return text.normalize('NFKC').toLowerCase().replaceAll('i\u0307', 'i')
}

export function useAccountFilter(provider?: string) {
  const query = useContext(AccountQuery)
  const name = useContext(ProviderName)
  const words = normalizeAccountFilterText(query).split(/\s+/)
  return {
    query,
    match: (...values: (string | null | undefined)[]) => {
      if (!query) {
        return true
      }
      const text = normalizeAccountFilterText([provider ?? name, ...values].join(' '))
      return words.every((word) => text.includes(word))
    }
  }
}
