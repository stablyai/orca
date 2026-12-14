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
  atDocumentStart = false,
  isHeader = false
): string {
  // A bare comma left in another header cell keeps Auto's sampler counting commas, so quoting only
  // the edited cell can turn ragged semicolon rows into a consistent comma count.
  const headerKeepsBareComma = values.some(
    (value, index) =>
      value === originalValues[index] &&
      value.includes(',') &&
      !originalTokens[index]?.startsWith('"')
  )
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
      // An unquoted header comma can make Auto reopen a semicolon or tab file as comma-separated.
      const quoteHeaderComma =
        isHeader && delimiter !== ',' && value.includes(',') && !headerKeepsBareComma
      return serializeCsvCell(
        value,
        delimiter,
        token?.startsWith('"') || quoteSingleField || quoteHeaderComma
      )
    })
    .join(delimiter)
}
