import type { PRCheckRunDetails } from '#shared/github/checks/check-types'
import { rethrowCheckDetailsAbort } from './check-details-abort'
import { mapCheckAnnotations } from './check-detail-field-mapping'

const MAX_ANNOTATIONS = 20
const MAX_ANNOTATION_PAGES = 5

type Annotations = PRCheckRunDetails['annotations']

function failuresFirst(annotations: Annotations): Annotations {
  if (annotations.length <= MAX_ANNOTATIONS) {
    return annotations
  }
  const rank = (annotation: Annotations[number]): number =>
    annotation.annotationLevel === 'failure' ? 0 : 1
  return annotations.toSorted((left, right) => rank(left) - rank(right)).slice(0, MAX_ANNOTATIONS)
}

export function createCheckAnnotationReader(
  fetchPage: (query: string, signal: AbortSignal) => Promise<{ stdout: string }>,
  total: number | null,
  hostSignal: AbortSignal
): {
  readFirstPage: () => Promise<Annotations>
  readLaterPages: (signal: AbortSignal) => Promise<Annotations>
} {
  let annotations: Annotations = []
  let offset = 0
  let perPage = 100
  let hasMore = total !== 0

  const readNextPage = async (signal: AbortSignal): Promise<boolean> => {
    // A smaller page after truncation must start at the same offset.
    const fetchNext = () => fetchPage(`per_page=${perPage}&page=${offset / perPage + 1}`, signal)
    const { stdout } = await fetchNext().catch((err: unknown) => {
      if (
        perPage === 100 &&
        err instanceof Error &&
        'outputTruncated' in err &&
        err.outputTruncated === true
      ) {
        perPage = 20
        return fetchNext()
      }
      throw err
    })
    const batch = mapCheckAnnotations(JSON.parse(stdout))
    annotations = failuresFirst([...annotations, ...batch])
    offset += batch.length
    return (
      batch.length >= perPage &&
      (total === null || offset < total) &&
      (annotations.length < MAX_ANNOTATIONS ||
        annotations.some((annotation) => annotation.annotationLevel !== 'failure'))
    )
  }

  const readPages = async (count: number, signal: AbortSignal): Promise<Annotations> => {
    try {
      for (let read = 0; read < count && hasMore; read++) {
        hasMore = await readNextPage(signal)
      }
    } catch (err) {
      hasMore = false
      rethrowCheckDetailsAbort(hostSignal, err)
      console.warn('getPRCheckDetails', 'annotations_failed')
    }
    return annotations
  }

  return {
    readFirstPage: () => readPages(1, hostSignal),
    readLaterPages: (signal) => readPages(MAX_ANNOTATION_PAGES - 1, signal)
  }
}
