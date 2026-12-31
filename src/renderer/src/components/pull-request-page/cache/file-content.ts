import { pullRequestFileContentCache } from '@/components/github/pr-file-content-cache'

export const { load: loadPRFileContents, evictRequest: evictPRFileContentRequest } =
  pullRequestFileContentCache
