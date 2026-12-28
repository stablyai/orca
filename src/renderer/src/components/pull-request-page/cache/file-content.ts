import { createPRFileContentCache } from '@/components/github/pr-file-content-cache'

export const { load: loadPRFileContents, evictRequest: evictPRFileContentRequest } =
  createPRFileContentCache()
