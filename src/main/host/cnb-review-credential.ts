let readToken: () => string | null = () => null

export function setCnbReviewTokenReader(reader: () => string | null): void {
  readToken = reader
}

export function getCnbReviewToken(): string | null {
  return readToken()
}
