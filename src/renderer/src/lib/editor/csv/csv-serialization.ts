export function serializeCsvCell(value: string, delimiter: string, quoted = false): string {
  return quoted || /["\r\n]/.test(value) || value.includes(delimiter) || value.startsWith('\ufeff')
    ? `"${value.replaceAll('"', '""')}"`
    : value
}

export function serializeCsvRecord(
  values: readonly string[],
  delimiter: string,
  originalValues: readonly string[] = [],
  originalTokens: readonly string[] = [],
  {
    atDocumentStart,
    quoteIfContains = []
  }: { atDocumentStart?: boolean; quoteIfContains?: readonly string[] } = {}
): string {
  return values
    .map((value, index) => {
      const token = originalTokens[index]
      const quoteSingleField = values.length === 1 && (value === '' || /[,;\t]/.test(value))
      // An unquoted U+FEFF at the very start of the file would be read as a BOM.
      const validToken =
        token !== undefined &&
        !(atDocumentStart && index === 0 && token.startsWith('\ufeff')) &&
        (token.startsWith('"') ? /^"(?:[^"]|"")*"$/.test(token) : !/["\r\n]/.test(token))
      if (
        value === originalValues[index] &&
        validToken &&
        !(quoteSingleField && !token?.startsWith('"'))
      ) {
        return token
      }
      return serializeCsvCell(
        value,
        delimiter,
        token?.startsWith('"') ||
          quoteSingleField ||
          quoteIfContains.some((text) => value.includes(text))
      )
    })
    .join(delimiter)
}
