import { decodeHtmlEntities } from '../../shared/text/html-entities'

// An HTML email or file as plain text: block ends become line breaks, tags go, entities are decoded.
export function htmlToText(html: string): string {
  let text = ''
  let last = 0
  let inHead = false
  let headText = ''
  let headTemplates = 0
  const tags =
    /<!--[\s\S]*?-->|<(script|style|title|noframes)(?=[\s/>])(?:[^<>"']|"[^"]*"|'[^']*')*>[\s\S]*?(?:<\/\1\s*>|$)|<(?:[^<>"']|"[^"]*"|'[^']*')+>/gi
  for (const match of html.matchAll(tags)) {
    const [tag, hidden] = match
    if (!inHead) {
      text += html.slice(last, match.index)
    } else if (headTemplates === 0) {
      headText += html.slice(last, match.index)
    }
    last = match.index + tag.length
    // Complete comments and quoted tags are consumed before they can change head state.
    if (inHead && /^<template(?=[\s/>])/i.test(tag)) {
      headTemplates++
    } else if (inHead && /^<\/template\s*>$/i.test(tag)) {
      headTemplates = Math.max(0, headTemplates - 1)
    } else if (/^<head(?=[\s/>])/i.test(tag)) {
      inHead = true
    } else if (headTemplates === 0 && /^<\/head\s*>$/i.test(tag)) {
      inHead = false
      headText = ''
    } else if (
      inHead &&
      headTemplates === 0 &&
      // Non-head start tags implicitly end an omitted head closing tag.
      /^<[a-z]/i.test(tag) &&
      !/^<(html|head|base|basefont|bgsound|link|meta|title|noscript|noframes|script|style|template)(?=[\s/>])/i.test(
        tag
      )
    ) {
      inHead = false
      text += headText
      headText = ''
    }
    if (!inHead && !hidden && !tag.startsWith('<!--')) {
      if (/^<br(?=[\s/>])/i.test(tag) || /^<\/(p|div|li|tr|h[1-6]|blockquote)\s*>$/i.test(tag)) {
        text += '\n'
      } else if (/^<li(?=[\s/>])/i.test(tag)) {
        text += '- '
      }
    }
  }
  // Without an explicit head end tag, non-template text belongs to the body.
  text += headText
  if (!inHead || headTemplates === 0) {
    text += html.slice(last)
  }
  return decodeHtmlEntities(
    // A plain space, not U+00A0, so the line-end trim below strips it.
    text.replace(/&nbsp;/gi, ' ')
  )
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
