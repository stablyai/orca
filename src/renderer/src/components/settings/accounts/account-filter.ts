import { createContext, useContext } from 'react'

export const AccountQuery = createContext('')
export const ProviderName = createContext('')

function normalize(text: string): string {
  return text.normalize('NFKC').toLowerCase()
}

function foldDottedI(text: string): string {
  return text.replaceAll('i\u0307', 'i')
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
      const normalizedText = normalize([provider ?? name, ...values].join(' '))
      const foldedText = foldDottedI(normalizedText)
      return words.every(
        (word) => normalizedText.includes(word) || foldedText.includes(foldDottedI(word))
      )
    }
  }
}
