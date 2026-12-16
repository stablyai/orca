export async function settleTemporaryStorageRequest<T>(
  request: () => Promise<T>,
  onFailure: (error: unknown) => void,
  onFinished?: () => void
): Promise<T> {
  try {
    return await request()
  } catch (error) {
    onFailure(error)
    throw error
  } finally {
    onFinished?.()
  }
}
