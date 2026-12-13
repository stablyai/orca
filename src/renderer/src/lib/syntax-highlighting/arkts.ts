export function isArkTs(language: string): boolean {
  return language === 'ets' || language === 'arkts'
}

// Feed the TS lexer a same-width declaration so its offsets still index the original ArkTS.
export function arkTsLexerInput(code: string): string {
  return code.replace(/(?<![.$\p{ID_Continue}])struct(?=\s+[\p{ID_Start}_$])/gu, 'class ')
}
