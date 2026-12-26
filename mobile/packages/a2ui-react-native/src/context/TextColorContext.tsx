import { createContext, useContext, type ReactNode } from "react";

const TextColorContext = createContext<string | undefined>(undefined);

export function TextColorProvider({
  value,
  children,
}: {
  value: string | undefined;
  children: ReactNode;
}) {
  return (
    <TextColorContext.Provider value={value}>
      {children}
    </TextColorContext.Provider>
  );
}

export function useTextColor(): string | undefined {
  return useContext(TextColorContext);
}
