import { createContext, useContext, type ReactNode } from "react";

import type { Theme } from "../types";

const ThemeContext = createContext<Theme | undefined>(undefined);

export function ThemeProvider({
  value,
  children,
}: {
  value: Theme | undefined;
  children: ReactNode;
}) {
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): Theme | undefined {
  return useContext(ThemeContext);
}
