import React, { Component, type ReactNode } from "react";
import { Text, View } from "react-native";

interface Props {
  children: ReactNode;
  surfaceId: string;
}

interface State {
  error: Error | null;
}

export class A2UIErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error) {
    console.warn(`[a2ui] surface ${this.props.surfaceId} crashed:`, error);
  }

  render() {
    if (this.state.error) {
      return (
        <View className="p-4 border border-red-200 bg-red-50 dark:bg-red-950/20 dark:border-red-900 rounded-2xl my-2">
          <Text className="text-xs font-semibold text-red-700 dark:text-red-400">
            ⚠ Surface failed to render: {this.state.error.message}
          </Text>
        </View>
      );
    }
    return this.props.children;
  }
}
