import { defineConfig, defineDocs, frontmatterSchema } from 'fumadocs-mdx/config'
import { z } from 'zod'
import { docsVersioning } from './versioning.config'
import lastModified from 'fumadocs-mdx/plugins/last-modified'
import { createGitLastModified } from './git-last-modified'

export const docs = defineDocs({
  dir: docsVersioning.current.sourceDir,
  docs: {
    schema: frontmatterSchema.extend({
      keywords: z.array(z.string()).optional()
    })
  }
})

export default defineConfig({
  plugins: [
    lastModified({
      versionControl: createGitLastModified(docsVersioning.current.sourceDir)
    })
  ],
  mdxOptions: {
    rehypeCodeOptions: {
      themes: {
        light: 'github-light',
        dark: 'github-dark-high-contrast'
      }
    },
    remarkPlugins: [],
    rehypePlugins: []
  }
})
