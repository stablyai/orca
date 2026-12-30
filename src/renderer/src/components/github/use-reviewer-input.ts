import { useCallback, useState, type SetStateAction } from 'react'
import { useFieldError } from '@/components/ui/field-error'

export function useReviewerInput() {
  const [reviewerInput, setInput] = useState('')
  const [error, setReviewerError] = useState<string | null>(null)
  const reviewerField = useFieldError(error, 'mt-1 text-xs text-destructive')
  const setReviewerInput = useCallback((value: SetStateAction<string>) => {
    setReviewerError(null)
    setInput(value)
  }, [])
  return { reviewerInput, setReviewerInput, reviewerField, setReviewerError }
}
